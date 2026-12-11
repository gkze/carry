/*
 * A patch's base: upstream plus each dependency's shipped commit, replayed in
 * dependency order in the patch's own worktree.
 */
import { Effect } from "effect";

import type { Patch } from "@carry/domain/config";
import { isShipped } from "@carry/domain/settlement";
import type { Settlement } from "@carry/domain/settlement";
import type { Worktree } from "@carry/git/worktree";

import { PatchBlocked, StackConflict } from "./errors";
import { replay } from "./replay";
import type { RunContext } from "./run";
import { refreshReplay } from "./steps";

export interface BaseInput {
  /** The patch's transitive dependencies, in application order. */
  readonly dependencies: readonly Patch["id"][];
  readonly patch: Patch;
  /** Every patch settled earlier in this run. */
  readonly settled: ReadonlyMap<Patch["id"], Settlement>;
}

export const prepareBase = (
  context: RunContext,
  worktree: Worktree,
  input: BaseInput,
) =>
  Effect.gen(function* () {
    const { patch, settled } = input;
    let base = context.capture.upstream;
    for (const id of input.dependencies) {
      const dependency = settled.get(id);
      if (dependency?._tag !== "Subsumed") {
        if (dependency === undefined || !isShipped(dependency))
          return yield* new PatchBlocked({
            patch: patch.id,
            reason: `dependency ${id} has no shipped commit`,
          });
        const replayed = yield* replay(
          refreshReplay(context, worktree.repository),
          {
            base,
            commit: dependency.commit,
            message: (original) => original,
            worktree,
          },
        );
        if (replayed._tag === "Conflicted")
          return yield* new StackConflict({
            patch: patch.id,
            paths: replayed.paths,
            while: "base",
          });
        if (replayed._tag === "Committed") base = replayed.commit;
      }
    }
    return base;
  });
