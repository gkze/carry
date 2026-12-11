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
import { droppedDependencyReason } from "./hold";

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
): readonly Settlement[] | undefined => {
  const goes = (id: PatchId) =>
    id === victim || (plan.closure.get(id) ?? []).includes(victim);
  const affected = settlements.filter(
    (entry) => isShipped(entry) && goes(entry.patch),
  );
  if (affected.some((entry) => patches.get(entry.patch)?.droppable !== true))
    return undefined;
  return settlements.map((settlement): Settlement => {
    if (!isShipped(settlement) || !goes(settlement.patch)) return settlement;
    const proposal = proposalOf(settlement);
    return {
      _tag: "Dropped",
      patch: settlement.patch,
      reason:
        settlement.patch === victim ? reason : droppedDependencyReason(victim),
      ...(proposal === undefined ? {} : { proposal }),
    };
  });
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
