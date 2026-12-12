import { Effect, Option } from "effect";

import type { Settlement } from "@carry/domain/settlement";
import { diffPaths, parent } from "@carry/git/history";
import type { Worktree } from "@carry/git/worktree";

import type { Built } from "./assemble-build";
import { droppableShipped } from "./drop-policy";
import type { DropPolicy } from "./drop-policy";

export interface Dropping extends DropPolicy {
  readonly worktree: Worktree;
}

/** The patch to leave out for a conflict, if any can go. */
export const conflictVictim = (
  dropping: Dropping,
  settlements: readonly Settlement[],
  conflict: Extract<Built, { readonly _tag: "Conflicted" }>,
) =>
  Effect.gen(function* () {
    if (dropping.patches.get(conflict.patch)?.droppable === true)
      return conflict.patch;
    const { repository } = dropping.worktree;
    const before = settlements.slice(
      0,
      settlements.findIndex((entry) => entry.patch === conflict.patch),
    );
    const found = yield* Effect.findFirst(
      droppableShipped(dropping, before),
      (candidate) =>
        Effect.gen(function* () {
          const below = yield* parent(repository, candidate.commit);
          const touched = yield* diffPaths(repository, below, candidate.commit);
          return touched.some((file) => conflict.paths.includes(file));
        }),
    );
    return found.pipe(
      Option.map(({ patch }) => patch),
      Option.getOrUndefined,
    );
  });
