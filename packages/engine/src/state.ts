/*
 * Guarding and tidying a state directory. One Carry process uses a state
 * directory at a time; a run identity stays bound to the configuration it
 * first ran under; and only the newest runs keep their refs, worktrees, and
 * files.
 */
import path from "node:path";

import { Effect, FileSystem, Option, Result, Schema } from "effect";

import { RunId } from "@carry/domain/identifiers";
import type { ConfigDigest } from "@carry/domain/identifiers";
import { removeWorktree, worktreeNames } from "@carry/git/linked";
import { deleteRef, listRefs } from "@carry/git/refs";
import { open } from "@carry/git/repository";

import { StateConflict } from "./errors";
import {
  journalDirectory,
  journalPath,
  journalsRoot,
  prunedPath,
  prunedRoot,
  runDirectory,
  runMarkerPath,
  runsDirectory,
  workspacePath,
  worktreesDirectory,
  worktreesRoot,
  writeFileAtomic,
} from "./files";
import {
  evaluateClaim,
  formatRunMarker,
  parseRunMarker,
} from "./journal-policy";
import { runRefPrefix, worktreeName } from "./names";

export { withStateLock } from "./state-lock";

const fsConcurrency = 16;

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
  Effect.all(
    [
      checkDirectory(journalsRoot(state)),
      checkDirectory(prunedRoot(state)),
      checkDirectory(runsDirectory(state)),
      checkDirectory(worktreesRoot(state)),
    ],
    { concurrency: fsConcurrency, discard: true },
  );

/** Only valid markers permit pruning. Inspect unclaimed state first. */
const inspectRun = (state: string, name: RunId) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs
      .lstat(runDirectory(state, name))
      .pipe(Effect.catchIf(isNotFound, () => Effect.void));
    if (directory === undefined) return;
    if (directory.type !== "Directory") return "invalid" as const;
    const marker = runMarkerPath(state, name);
    const info = yield* fs
      .lstat(marker)
      .pipe(Effect.catchIf(isNotFound, () => Effect.void));
    if (info === undefined) return "missing-marker" as const;
    if (info.type !== "File") return "invalid" as const;
    const parsed = parseRunMarker(yield* fs.readFileString(marker));
    if (Result.isFailure(parsed)) return "invalid" as const;
    return {
      marker: parsed.success,
      name,
      time: Option.getOrUndefined(info.mtime)?.getTime(),
    };
  }).pipe(Effect.mapError(stateFailure(`cannot inspect run ${name}`)));

/**
 * Initialization can leave empty directories before the marker is published.
 * Never adopt leftover files, including a partial marker write.
 */
const inspectUnclaimed = (directories: readonly string[]) =>
  FileSystem.FileSystem.use((fs) =>
    Effect.forEach(
      directories,
      (directory) =>
        fs.readDirectory(directory).pipe(
          Effect.map((entries) => entries.length > 0),
          Effect.catchIf(isNotFound, () => Effect.succeed(false)),
          Effect.mapError(stateFailure(`cannot inspect ${directory}`)),
        ),
      { concurrency: fsConcurrency },
    ),
  ).pipe(
    Effect.map((populated) =>
      populated.includes(true) ? ("unmarked" as const) : undefined,
    ),
  );

/**
 * Bind `run` to the configuration digest `config`. Reusing a run identity under
 * another configuration is refused, so one run's refs, worktrees, and files
 * never mix two policies.
 */
export const claimRun = (
  state: string,
  run: RunId,
  { config, remote }: { config: ConfigDigest; remote?: string | undefined },
) =>
  Effect.gen(function* () {
    yield* checkRoots(state);
    const directories = [
      worktreesDirectory(state, run),
      journalDirectory(state, run),
    ];
    yield* Effect.forEach(directories, checkDirectory, {
      concurrency: fsConcurrency,
      discard: true,
    });
    const fsService = yield* FileSystem.FileSystem;
    const file = runMarkerPath(state, run);
    const recorded = yield* inspectRun(state, run);
    if (recorded === "invalid")
      return yield* new StateConflict({
        reason: `invalid run directory or marker for ${run}`,
      });
    const unclaimed =
      recorded === "missing-marker"
        ? [...directories, runDirectory(state, run)]
        : directories;
    const marker = typeof recorded === "object" ? recorded.marker : undefined;
    const decision = evaluateClaim({
      config,
      ...(remote === undefined ? {} : { remote }),
      existing: marker ?? (yield* inspectUnclaimed(unclaimed)),
      pruned: yield* fsService
        .exists(prunedPath(state, run))
        .pipe(
          Effect.mapError(stateFailure("cannot inspect pruned identities")),
        ),
      run,
    });
    if (decision._tag === "Refuse")
      return yield* new StateConflict({ reason: decision.reason });
    if (marker?.journal === "legacy") return journalPath(state);
    yield* fsService
      .makeDirectory(journalDirectory(state, run), { recursive: true })
      .pipe(Effect.mapError(stateFailure("cannot prepare journal")));
    if (decision._tag === "Claim")
      yield* writeFileAtomic(
        file,
        formatRunMarker(config, decision.marker.journal, remote),
      ).pipe(Effect.mapError(stateFailure(`cannot record run marker ${file}`)));
    return journalPath(state, run);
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
      { concurrency: fsConcurrency },
    );
    return dated
      .flatMap((entry) =>
        typeof entry !== "object" || entry.time === undefined
          ? []
          : [{ name: entry.name, time: entry.time }],
      )
      .toSorted((first, second) => second.time - first.time)
      .map(({ name }) => name);
  });

/**
 * Remove every run but the newest `keep`: their refs, worktrees, and files.
 * Mark each retired identity before cleanup and remove the marker last so even
 * an interrupted prune can be resumed and cannot reuse a partial run.
 */
export const pruneRuns = (repository: string, state: string, keep: number) =>
  Effect.gen(function* () {
    yield* checkRoots(state);
    const fsService = yield* FileSystem.FileSystem;
    const expired = (yield* runsByAge(state)).slice(Math.max(0, keep));
    if (expired.length === 0) return expired;
    const opened = yield* open(repository);
    const worktrees = new Set(yield* worktreeNames(opened));
    const remove = (file: string) =>
      fsService.remove(file, { force: true, recursive: true });
    // Runs share one Repository handle, so ref and worktree cleanup is serial.
    const removed = yield* Effect.forEach(
      expired,
      (run) =>
        Effect.gen(function* () {
          const directory = worktreesDirectory(state, run);
          yield* checkDirectory(directory);
          yield* writeFileAtomic(prunedPath(state, run), "").pipe(
            Effect.mapError(stateFailure(`cannot retire run ${run}`)),
          );
          const purposes = yield* fsService.readDirectory(directory).pipe(
            Effect.catchIf(isNotFound, () => Effect.succeed<string[]>([])),
            Effect.mapError(stateFailure(`cannot list worktrees for ${run}`)),
          );
          const refs = yield* listRefs(opened, runRefPrefix(run));
          yield* Effect.forEach(
            [...refs.keys()],
            (ref) => deleteRef(opened, ref),
            { concurrency: 1, discard: true },
          );
          yield* Effect.forEach(
            purposes
              .map((purpose) => ({
                directory: workspacePath(state, run, purpose),
                name: worktreeName(run, purpose),
              }))
              .filter(({ name }) => worktrees.has(name)),
            (tree) => removeWorktree(opened, tree.name, tree.directory),
            { concurrency: 1, discard: true },
          );
          yield* Effect.all(
            [remove(directory), remove(journalDirectory(state, run))],
            { concurrency: 2 },
          ).pipe(Effect.mapError(stateFailure(`cannot remove run ${run}`)));
          // Keep the marker discoverable until all other contents are gone.
          const reports = runDirectory(state, run);
          const marker = runMarkerPath(state, run);
          const entries = yield* fsService
            .readDirectory(reports)
            .pipe(Effect.mapError(stateFailure(`cannot list run ${run}`)));
          yield* Effect.forEach(
            entries
              .map((entry) => path.join(reports, entry))
              .filter((file) => file !== marker),
            remove,
            { concurrency: fsConcurrency, discard: true },
          ).pipe(Effect.mapError(stateFailure(`cannot remove run ${run}`)));
          yield* remove(reports).pipe(
            Effect.mapError(stateFailure(`cannot remove run ${run}`)),
          );
          return [run] as const;
        }).pipe(
          Effect.tapError((error) =>
            Effect.logWarning(`could not prune run ${run}: ${error.message}`),
          ),
          Effect.orElseSucceed(() => [] as readonly RunId[]),
        ),
      { concurrency: 1 },
    );
    return removed.flat();
  });
