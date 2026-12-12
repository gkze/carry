/*
 * Guarding and tidying a state directory. One Carry process uses a state
 * directory at a time; a run identity stays bound to the configuration it
 * first ran under; and only the newest runs keep their refs, worktrees, and
 * files.
 */
import { Effect, FileSystem, Option } from "effect";

import type { RunId } from "@carry/domain/identifiers";
import { deleteRef, listRefs } from "@carry/git/refs";
import { open } from "@carry/git/repository";
import { removeWorktree, worktreeNames } from "@carry/git/worktree";

import { StateConflict } from "./errors";
import {
  runDirectory,
  runMarkerPath,
  runsDirectory,
  worktreesDirectory,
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

/**
 * Bind `run` to the configuration digest `config`. Reusing a run identity under
 * another configuration is refused, so one run's refs, worktrees, and files
 * never mix two policies.
 */
export const claimRun = (state: string, run: RunId, config: string) =>
  Effect.gen(function* () {
    const file = runMarkerPath(state, run);
    const fsService = yield* FileSystem.FileSystem;
    const recorded = yield* fsService.readFileString(file).pipe(
      Effect.map(Option.some),
      Effect.catchIf(isNotFound, () => Effect.succeed(Option.none<string>())),
      Effect.mapError(stateFailure(`cannot read run marker ${file}`)),
    );
    if (Option.isSome(recorded) && recorded.value.trim() !== config)
      return yield* new StateConflict({
        reason:
          `run ${run} already ran under another configuration; ` +
          "choose a new run identity",
      });
    if (Option.isNone(recorded))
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
    const dated = yield* Effect.all(
      names.map((name) =>
        fsService.stat(runMarkerPath(state, name)).pipe(
          Effect.map((info) => ({
            name,
            time: Option.match(info.mtime, {
              onNone: () => 0,
              onSome: (date) => date.getTime(),
            }),
          })),
          Effect.catchIf(isNotFound, () => Effect.succeed({ name, time: 0 })),
          Effect.mapError(stateFailure(`cannot inspect run ${name}`)),
        ),
      ),
    );
    return dated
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
    const fsService = yield* FileSystem.FileSystem;
    const expired = (yield* runsByAge(state)).slice(Math.max(0, keep));
    if (expired.length === 0) return expired;
    const opened = yield* open(repository);
    const worktrees = new Set(yield* worktreeNames(opened));
    const removed: string[] = [];
    for (const run of expired) {
      const done = yield* Effect.gen(function* () {
        const refs = yield* listRefs(opened, runRefPrefix(run));
        for (const ref of refs.keys()) yield* deleteRef(opened, ref);
        const directory = worktreesDirectory(state, run);
        const purposes = yield* fsService.readDirectory(directory).pipe(
          Effect.catchIf(isNotFound, () => Effect.succeed<string[]>([])),
          Effect.mapError(stateFailure(`cannot list worktrees for ${run}`)),
        );
        for (const purpose of purposes) {
          const name = worktreeName(run, purpose);
          if (worktrees.has(name)) yield* removeWorktree(opened, name);
        }
        yield* Effect.all([
          fsService.remove(directory, { force: true, recursive: true }),
          fsService.remove(runDirectory(state, run), {
            force: true,
            recursive: true,
          }),
        ]).pipe(Effect.mapError(stateFailure(`cannot remove run ${run}`)));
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
