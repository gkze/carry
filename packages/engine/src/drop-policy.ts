/*
 * Choosing which patches assembly leaves out. A dropped patch takes every
 * patch that requires it along, and a patch that would go but is not
 * droppable means nothing can be dropped.
 */
import type { Patch } from "@carry/domain/config";
import type { PatchId } from "@carry/domain/identifiers";
import type { Plan } from "@carry/domain/plan";
import { isShipped, proposalOf } from "@carry/domain/settlement";
import type { Settlement } from "@carry/domain/settlement";

export interface DropPolicy {
  readonly patches: ReadonlyMap<PatchId, Patch>;
  readonly plan: Plan;
}
/** Reason when a patch is dropped or blocked by a dropped dependency. */
export const droppedDependencyReason = (dependency: PatchId) =>
  `requires ${dependency}, which is dropped`;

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
  { patches, plan }: DropPolicy,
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
  { patches }: DropPolicy,
  settlements: readonly Settlement[],
) =>
  settlements
    .filter((entry) => isShipped(entry))
    .filter((entry) => patches.get(entry.patch)?.droppable === true)
    .toReversed();
