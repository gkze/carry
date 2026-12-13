/*
 * Guarding and tidying a state directory. One Carry process uses a state
 * directory at a time; a run identity stays bound to the configuration it
 * first ran under; and only the newest runs keep their refs, worktrees, and
 * files.
 */
import path from "node:path";

import { Effect, FileSystem, Option, Schema } from "effect";

import { ConfigDigest, RunId } from "@carry/domain/identifiers";
import { deleteRef, listRefs } from "@carry/git/refs";
import { open } from "@carry/git/repository";
import { removeWorktree, worktreeNames } from "@carry/git/worktree";

import { StateConflict } from "./errors";
import {
  runDirectory,
  runMarkerPath,
  runsDirectory,
  worktreesDirectory,
  worktreesRoot,
  writeFileAtomic,
} from "./files";
import { worktreeName } from "./names";
import { runRefPrefix } from "./run";

export { withStateLock } from "./state-lock";

const isNotFound = (error: { readonly reason: { readonly _tag: string } }) =>
  error.reason._tag === "NotFound";

const stateFailure =
  (prefix: string) => (cause: { readonly message: string }) =>
    new StateConflict({ reason: `${prefix}: ${cause.message}` });

/** A missing directory is normal; a link would redirect recursive cleanup. */
const checkDirectory = (directory: string) =>
  FileSystem.FileSystem.use((fs) => fs.lstat(directory)).pipe(
    Effect.catchIf(isNotFound, () => Effect.void),
    Effect.mapError(stateFailure(`cannot inspect ${directory}`)),
    Effect.flatMap((info) =>
      info === undefined || info.type === "Directory"
        ? Effect.void
        : Effect.fail(
            new StateConflict({
              reason: `expected a directory at ${directory}`,
            }),
          ),
    ),
  );

const checkRoots = (state: string) =>
  Effect.all([
    checkDirectory(runsDirectory(state)),
    checkDirectory(worktreesRoot(state)),
  ]);

/** Only absence permits a new claim. Only a valid claim permits pruning. */
const inspectRun = (state: string, name: RunId) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.lstat(runDirectory(state, name));
    if (directory.type !== "Directory") return "invalid" as const;
    const marker = runMarkerPath(state, name);
    const info = yield* fs.lstat(marker);
    if (info.type !== "File") return "invalid" as const;
    const digest = (yield* fs.readFileString(marker)).trim();
    if (!Schema.is(ConfigDigest)(digest)) return "invalid" as const;
    return { digest, name, time: Option.getOrUndefined(info.mtime)?.getTime() };
  }).pipe(
    Effect.catchIf(isNotFound, () => Effect.void),
    Effect.mapError(stateFailure(`cannot inspect run ${name}`)),
  );

/**
 * Bind `run` to the configuration digest `config`. Reusing a run identity under
 * another configuration is refused, so one run's refs, worktrees, and files
 * never mix two policies.
 */
export const claimRun = (state: string, run: RunId, config: ConfigDigest) =>
  Effect.gen(function* () {
    yield* checkRoots(state);
    yield* checkDirectory(worktreesDirectory(state, run));
    const file = runMarkerPath(state, run);
    const recorded = yield* inspectRun(state, run);
    if (recorded === "invalid")
      return yield* new StateConflict({
        reason: `invalid run directory or marker for ${run}`,
      });
    if (recorded !== undefined && recorded.digest !== config)
      return yield* new StateConflict({
        reason:
          `run ${run} already ran under another configuration; ` +
          "choose a new run identity",
      });
    if (recorded === undefined)
      yield* writeFileAtomic(file, `${config}\n`).pipe(
        Effect.mapError(stateFailure(`cannot record run marker ${file}`)),
      );
  });

/** The runs in a state directory, newest first by when they were claimed. */
const runsByAge = (state: string) =>
  Effect.gen(function* () {
    const fsService = yield* FileSystem.FileSystem;
    const names = yield* fsService.readDirectory(runsDirectory(state)).pipe(
      Effect.catchIf(isNotFound, () => Effect.succeed<string[]>([])),
      Effect.mapError(stateFailure(`cannot list runs in ${state}`)),
    );
    const runs = names.filter(Schema.is(RunId));
    const dated = yield* Effect.all(
      runs.map((name) => inspectRun(state, name)),
    );
    return dated
      .flatMap((entry) =>
        entry === undefined || entry === "invalid" || entry.time === undefined
          ? []
          : [{ name: entry.name, time: entry.time }],
      )
      .toSorted((first, second) => second.time - first.time)
      .map(({ name }) => name);
  });

/**
 * Remove every run but the newest `keep`: their refs, worktrees, and files.
 * Returns the runs removed. The journal keeps their records, which take no
 * space worth reclaiming and let an old run identity still be refused.
 */
export const pruneRuns = (repository: string, state: string, keep: number) =>
  Effect.gen(function* () {
    yield* checkRoots(state);
    const fsService = yield* FileSystem.FileSystem;
    const expired = (yield* runsByAge(state)).slice(Math.max(0, keep));
    if (expired.length === 0) return expired;
    const opened = yield* open(repository);
    const worktrees = new Set(yield* worktreeNames(opened));
    const removed: RunId[] = [];
    for (const run of expired) {
      const done = yield* Effect.gen(function* () {
        const directory = worktreesDirectory(state, run);
        yield* checkDirectory(directory);
        const purposes = yield* fsService.readDirectory(directory).pipe(
          Effect.catchIf(isNotFound, () => Effect.succeed<string[]>([])),
          Effect.mapError(stateFailure(`cannot list worktrees for ${run}`)),
        );
        const refs = yield* listRefs(opened, runRefPrefix(run));
        for (const ref of refs.keys()) yield* deleteRef(opened, ref);
        for (const purpose of purposes) {
          const name = worktreeName(run, purpose);
          if (worktrees.has(name)) yield* removeWorktree(opened, name);
        }
        const remove = (file: string) =>
          fsService.remove(file, { force: true, recursive: true });
        yield* remove(directory);
        // Keep the marker discoverable until all other contents are gone.
        const reports = runDirectory(state, run);
        const marker = runMarkerPath(state, run);
        for (const entry of yield* fsService.readDirectory(reports)) {
          const file = path.join(reports, entry);
          if (file !== marker) yield* remove(file);
        }
        yield* remove(reports);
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
