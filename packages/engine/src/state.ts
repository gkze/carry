/*
 * Guarding and tidying a state directory. One Carry process uses a state
 * directory at a time; a run identity stays bound to the configuration it
 * first ran under; and only the newest runs keep their refs, worktrees, and
 * files.
 */
import fs from "node:fs/promises";
import path from "node:path";

import { Effect, Option } from "effect";

import type { RunId } from "@carry/domain/identifiers";
import { deleteRef, listRefs } from "@carry/git/refs";
import { open } from "@carry/git/repository";
import { removeWorktree, worktreeNames } from "@carry/git/worktree";

import { StateConflict } from "./errors";
import { runDirectory } from "./report";
import { worktreeName } from "./run";

const lockFile = (state: string) => path.join(state, "lock");

/** The `code` of a Node.js system error, or `undefined` for any other value. */
const errorCode = (error: unknown) =>
  error instanceof Error && "code" in error ? error.code : undefined;

const reasonOf = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

/** Whether a process with this identifier is running. */
const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
};

/**
 * Atomically publish `token` at `file` via a sibling temp file + hard link so
 * no reader ever sees an empty lock file.
 */
const createLock = async (file: string, token: string) => {
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temp, `${token}\n`);
  try {
    await fs.link(temp, file);
    return true;
  } catch (error) {
    if (errorCode(error) === "EEXIST") return false;
    throw error;
  } finally {
    await fs.rm(temp, { force: true }).catch(() => {
      /* Best-effort temp cleanup. */
    });
  }
};

type LockStatus =
  | { readonly _tag: "Absent" }
  | { readonly _tag: "Live"; readonly pid: number }
  | { readonly _tag: "Stale"; readonly content: string };

/** Inspect the lock at `file`: absent, live holder, or stale. */
const inspectLock = async (file: string): Promise<LockStatus> => {
  try {
    const content = (await fs.readFile(file, "utf8")).trim();
    const holder = Math.trunc(Number(content.split(":", 1)[0]?.trim() ?? ""));
    return Number.isInteger(holder) && holder > 0 && running(holder)
      ? { _tag: "Live", pid: holder }
      : { _tag: "Stale", content };
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { _tag: "Absent" };
    throw error;
  }
};

const maxLockAttempts = 4;

/**
 * Take the lock at `file` with `token`. Returns the identifier of the live
 * process that holds it instead, or `undefined` once this process holds it.
 */
const tryLock = async (
  file: string,
  token: string,
  attempt = 0,
): Promise<number | undefined> => {
  if (await createLock(file, token)) return;
  const status = await inspectLock(file);
  if (status._tag === "Live") return status.pid;
  if (attempt + 1 >= maxLockAttempts)
    throw new Error("could not acquire state lock after concurrent takeover");
  if (status._tag === "Absent") return tryLock(file, token, attempt + 1);
  /* Move the stale lock aside atomically; restore if a live holder raced in. */
  const stale = `${file}.stale.${crypto.randomUUID()}`;
  try {
    await fs.rename(file, stale);
    const moved = (await fs.readFile(stale, "utf8")).trim();
    if (moved !== status.content)
      await fs.link(stale, file).catch(() => {
        /* Another live process already owns `file`. */
      });
    await fs.rm(stale, { force: true });
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  return tryLock(file, token, attempt + 1);
};

const releaseLock = async (file: string, token: string) => {
  const content = await fs.readFile(file, "utf8").catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return "";
    throw error;
  });
  if (content.trim() === token) await fs.rm(file, { force: true });
};

/**
 * Run `effect` holding the state directory's lock. Another live Carry process
 * holding it fails fast; a lock left by a process that exited is taken over.
 */
export const withStateLock = <A, E, R>(
  state: string,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.gen(function* () {
      const token = `${String(process.pid)}:${crypto.randomUUID()}`;
      yield* Effect.tryPromise({
        catch: (cause) =>
          new StateConflict({
            reason: `cannot prepare ${state}: ${reasonOf(cause)}`,
          }),
        try: () => fs.mkdir(state, { recursive: true }),
      });
      const holder = yield* Effect.tryPromise({
        catch: (cause) =>
          new StateConflict({
            reason: `cannot lock ${state}: ${reasonOf(cause)}`,
          }),
        try: () => tryLock(lockFile(state), token),
      });
      if (holder !== undefined)
        return yield* new StateConflict({
          reason: `Carry process ${String(holder)} is using ${state}`,
        });
      return token;
    }),
    () => effect,
    (token) =>
      Effect.tryPromise({
        catch: reasonOf,
        try: () => releaseLock(lockFile(state), token),
      }).pipe(
        Effect.tapError((error) =>
          Effect.logWarning(
            `could not release state lock in ${state}: ${error}`,
          ),
        ),
        Effect.ignore,
      ),
  );

const markerFile = (state: string, run: RunId) =>
  path.join(runDirectory(state, run), "config");

const writeAtomic = async (file: string, content: string) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temp, content);
  await fs.rename(temp, file);
};

/**
 * Bind `run` to the configuration digest `config`. Reusing a run identity under
 * another configuration is refused, so one run's refs, worktrees, and files
 * never mix two policies.
 */
export const claimRun = (state: string, run: RunId, config: string) =>
  Effect.gen(function* () {
    const file = markerFile(state, run);
    const recorded = yield* Effect.tryPromise({
      catch: (cause) =>
        new StateConflict({
          reason: `cannot read run marker ${file}: ${reasonOf(cause)}`,
        }),
      try: () =>
        fs.readFile(file, "utf8").then(Option.some, (error: unknown) => {
          if (errorCode(error) === "ENOENT") return Option.none<string>();
          throw error;
        }),
    });
    if (Option.isSome(recorded) && recorded.value.trim() !== config)
      return yield* new StateConflict({
        reason:
          `run ${run} already ran under another configuration; ` +
          "choose a new run identity",
      });
    if (Option.isNone(recorded))
      yield* Effect.tryPromise({
        catch: (cause) =>
          new StateConflict({
            reason: `cannot record run marker ${file}: ${reasonOf(cause)}`,
          }),
        try: () => writeAtomic(file, `${config}\n`),
      });
  });

/** The runs in a state directory, newest first by when they were claimed. */
const runsByAge = (state: string) =>
  Effect.tryPromise({
    catch: (cause) =>
      new StateConflict({
        reason: `cannot list runs in ${state}: ${reasonOf(cause)}`,
      }),
    try: async () => {
      const root = path.join(state, "runs");
      const names = await fs.readdir(root).catch((error: unknown) => {
        if (errorCode(error) === "ENOENT") return [] as string[];
        throw error;
      });
      const dated = await Promise.all(
        names.map(async (name) => ({
          name,
          time: await fs
            .stat(path.join(root, name, "config"))
            .then((stat) => stat.mtimeMs)
            .catch(() => 0),
        })),
      );
      return dated
        .toSorted((first, second) => second.time - first.time)
        .map(({ name }) => name);
    },
  });

/**
 * Remove every run but the newest `keep`: their refs, worktrees, and files.
 * Returns the runs removed. The journal keeps their records, which take no
 * space worth reclaiming and let an old run identity still be refused.
 */
export const pruneRuns = (repository: string, state: string, keep: number) =>
  Effect.gen(function* () {
    const runs = yield* runsByAge(state);
    const expired = runs.slice(Math.max(0, keep));
    if (expired.length === 0) return expired;
    const opened = yield* open(repository);
    const worktrees = new Set(yield* worktreeNames(opened));
    const removed: string[] = [];
    for (const run of expired) {
      const done = yield* Effect.gen(function* () {
        const refs = yield* listRefs(opened, `refs/carry/runs/${run}/`);
        for (const ref of refs.keys()) yield* deleteRef(opened, ref);
        const directory = path.join(state, "worktrees", run);
        const purposes = yield* Effect.tryPromise({
          catch: (cause) =>
            new StateConflict({
              reason: `cannot list worktrees for ${run}: ${reasonOf(cause)}`,
            }),
          try: () =>
            fs.readdir(directory).catch((error: unknown) => {
              if (errorCode(error) === "ENOENT") return [] as string[];
              throw error;
            }),
        });
        for (const purpose of purposes) {
          const name = worktreeName(run, purpose);
          if (worktrees.has(name)) yield* removeWorktree(opened, name);
        }
        yield* Effect.tryPromise({
          catch: (cause) =>
            new StateConflict({
              reason: `cannot remove run ${run}: ${reasonOf(cause)}`,
            }),
          try: () =>
            Promise.all([
              fs.rm(directory, { force: true, recursive: true }),
              fs.rm(path.join(state, "runs", run), {
                force: true,
                recursive: true,
              }),
            ]),
        });
        return true;
      }).pipe(
        Effect.tapError((error) =>
          Effect.logWarning(`could not prune run ${run}: ${error.message}`),
        ),
        Effect.orElseSucceed(() => false),
      );
      if (done) removed.push(run);
    }
    return removed;
  });
