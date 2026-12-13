/*
 * Process-scoped state directory lock. One Carry process uses a state
 * directory at a time; a lock left by a process that exited is replaced
 * behind a serialized takeover lock without unlinking any live holder.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { Effect, Option, Schema } from "effect";

import { StateConflict } from "./errors";
import { Holder, LockToken } from "./lock-token";

const lockFile = (state: string) => path.join(state, "lock");
const takeoverFile = (state: string) => path.join(state, "lock.takeover");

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
  try {
    await fs.writeFile(temp, `${token}\n`);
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
  | { readonly _tag: "Stale" };

const decodeToken = Schema.decodeUnknownOption(LockToken);
const decodeHolder = Schema.decodeUnknownOption(Holder);
const encodeToken = Schema.encodeEffect(LockToken);

/** Inspect the lock at `file`: absent, live holder, or stale. */
const inspectLock = async (file: string): Promise<LockStatus> => {
  try {
    const content = (await fs.readFile(file, "utf8")).trim();
    // Even an incomplete token must not displace a live holder.
    const holder = Option.match(decodeToken(content), {
      onNone: () => decodeHolder(content.split(":", 1)[0]),
      onSome: ([pid]) => Option.some(pid),
    });
    return Option.isSome(holder) && running(holder.value)
      ? { _tag: "Live", pid: holder.value }
      : { _tag: "Stale" };
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { _tag: "Absent" };
    throw error;
  }
};

const maxLockAttempts = 4;
const takeoverBackoffMs = 25;

const releaseLock = async (file: string, token: string) => {
  const content = await fs.readFile(file, "utf8").catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return "";
    throw error;
  });
  if (content.trim() === token) await fs.rm(file, { force: true });
};

/**
 * Atomically move a stale lock aside and discard it only if the moved file is
 * still stale; if a live holder raced in, restore the hard link before
 * cleanup.
 */
const sweepStale = async (target: string): Promise<number | undefined> => {
  const moved = `${target}.stale.${crypto.randomUUID()}`;
  try {
    await fs.rename(target, moved);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  try {
    const status = await inspectLock(moved);
    if (status._tag !== "Live") return;
    await fs.link(moved, target).catch(() => {
      /* Another live process already published `target`. */
    });
    return status.pid;
  } finally {
    await fs.rm(moved, { force: true }).catch(() => {
      /* Best-effort stale cleanup. */
    });
  }
};

/** Serialize stale-lock replacement behind a short-lived takeover lock. */
const replaceStale = async (
  file: string,
  takeover: string,
  token: string,
): Promise<number | undefined> => {
  const acquired = await createLock(takeover, token);
  if (!acquired) {
    const takeoverStatus = await inspectLock(takeover);
    if (takeoverStatus._tag === "Stale") await sweepStale(takeover);
    else if (takeoverStatus._tag === "Live") await sleep(takeoverBackoffMs);
    return;
  }
  try {
    const current = await inspectLock(file);
    if (current._tag === "Live") return current.pid;
    return current._tag === "Stale" ? await sweepStale(file) : undefined;
  } finally {
    await releaseLock(takeover, token);
  }
};

/** Take the lock at `state`; returns the live holder's PID when busy. */
const tryLock = async (
  state: string,
  token: string,
  attempt = 0,
): Promise<number | undefined> => {
  const file = lockFile(state);
  if (await createLock(file, token)) return;
  const status = await inspectLock(file);
  if (status._tag === "Live") return status.pid;
  if (attempt + 1 >= maxLockAttempts)
    throw new Error("could not acquire state lock after concurrent takeover");
  if (status._tag === "Stale") {
    const live = await replaceStale(file, takeoverFile(state), token);
    if (live !== undefined) return live;
  }
  return tryLock(state, token, attempt + 1);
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
      const token = yield* encodeToken([
        process.pid,
        ":",
        crypto.randomUUID(),
      ]).pipe(Effect.orDie);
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
        try: () => tryLock(state, token),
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
