/*
 * The dependency graph of a patch stack. A plan is computed once from a decoded
 * configuration; every later step relies on its order and closures instead of
 * re-deriving them.
 */
import { Result, Schema } from "effect";

import type { Patch } from "./config";
import { PatchId } from "./identifiers";

export class PlanError extends Schema.TaggedError<PlanError>()("PlanError", {
  detail: Schema.String,
  patch: PatchId,
  problem: Schema.Literals(["cycle", "duplicate", "missing-dependency"]),
}) {}

export interface Plan {
  /**
   * Every patch's transitive dependencies, in application order, excluding the
   * patch itself.
   */
  readonly closure: ReadonlyMap<PatchId, readonly PatchId[]>;
  /** Patches in an order where each follows everything it requires. */
  readonly order: readonly Patch[];
}

type Visit = Result.Result<void, PlanError>;

/**
 * Order patches so dependencies come first, keeping configuration order
 * otherwise. Duplicate identities, unknown dependencies, and cycles are
 * rejected rather than resolved.
 */
export const plan = (
  patches: readonly Patch[],
): Result.Result<Plan, PlanError> => {
  const byId = new Map<PatchId, Patch>();
  for (const patch of patches) {
    if (byId.has(patch.id))
      return Result.fail(
        new PlanError({
          detail: "declared more than once",
          patch: patch.id,
          problem: "duplicate",
        }),
      );
    byId.set(patch.id, patch);
  }
  const order: Patch[] = [];
  const closure = new Map<PatchId, readonly PatchId[]>();
  const visiting = new Set<PatchId>();
  const visit = (patch: Patch): Visit => {
    if (closure.has(patch.id)) return Result.void;
    if (visiting.has(patch.id))
      return Result.fail(
        new PlanError({
          detail: "requires itself through its dependencies",
          patch: patch.id,
          problem: "cycle",
        }),
      );
    visiting.add(patch.id);
    const reached = new Set<PatchId>();
    for (const id of patch.requires) {
      const dependency = byId.get(id);
      if (dependency === undefined)
        return Result.fail(
          new PlanError({
            detail: `requires undeclared patch ${id}`,
            patch: patch.id,
            problem: "missing-dependency",
          }),
        );
      const visited = visit(dependency);
      if (Result.isFailure(visited)) return visited;
      for (const inherited of closure.get(id) ?? []) reached.add(inherited);
      reached.add(id);
    }
    visiting.delete(patch.id);
    closure.set(
      patch.id,
      order.map(({ id }) => id).filter((id) => reached.has(id)),
    );
    order.push(patch);
    return Result.void;
  };
  for (const patch of patches) {
    const visited = visit(patch);
    if (Result.isFailure(visited)) return Result.fail(visited.failure);
  }
  return Result.succeed({ closure, order });
};
