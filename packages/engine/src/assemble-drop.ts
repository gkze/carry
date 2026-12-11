/*
 * Choosing which patches assembly leaves out. A dropped patch takes every
 * patch that requires it along, and a patch that would go but is not
 * droppable means nothing can be dropped.
 */
import { Effect, Option } from "effect";

import type { Patch } from "@carry/domain/config";
import type { PatchId } from "@carry/domain/identifiers";
import type { Plan } from "@carry/domain/plan";
import { isShipped, proposalOf } from "@carry/domain/settlement";
import type { Settlement } from "@carry/domain/settlement";
import { diffPaths, parent } from "@carry/git/history";
import type { Worktree } from "@carry/git/worktree";

import type { Built } from "./assemble-build";

/** What assembly needs to know to leave patches out. */
export interface Dropping {
  readonly patches: ReadonlyMap<PatchId, Patch>;
  readonly plan: Plan;
  /** The stack worktree, whose repository holds every patch commit. */
  readonly worktree: Worktree;
}

/** A patch to leave out, and why. */
export interface Drop {
  readonly reason: string;
  readonly victim: PatchId;
}

/**
 * Leave `victim` and everything that requires it out, or `undefined` when a
 * patch that would go is not droppable.
 */
export const dropWithDependents = (
  { patches, plan }: Dropping,
  settlements: readonly Settlement[],
  { reason, victim }: Drop,
) => {
  const goes = (id: PatchId) =>
    id === victim || (plan.closure.get(id) ?? []).includes(victim);
  const next: Settlement[] = [];
  for (const settlement of settlements) {
    if (isShipped(settlement) && goes(settlement.patch)) {
      if (patches.get(settlement.patch)?.droppable !== true) return;
      const proposal = proposalOf(settlement);
      next.push({
        _tag: "Dropped",
        patch: settlement.patch,
        reason:
          settlement.patch === victim
            ? reason
            : `requires ${victim}, which is dropped`,
        ...(proposal === undefined ? {} : { proposal }),
      });
    } else next.push(settlement);
  }
  return next;
};

/** The droppable shipped patches, latest first. */
export const droppableShipped = (
  { patches }: Dropping,
  settlements: readonly Settlement[],
) =>
  settlements
    .filter((entry) => isShipped(entry))
    .filter((entry) => patches.get(entry.patch)?.droppable === true)
    .toReversed();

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
