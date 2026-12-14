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

interface PlanState {
  readonly closure: ReadonlyMap<PatchId, readonly PatchId[]>;
  readonly order: readonly Patch[];
}

const indexPatches = (
  patches: readonly Patch[],
): Result.Result<ReadonlyMap<PatchId, Patch>, PlanError> =>
  patches.reduce<Result.Result<ReadonlyMap<PatchId, Patch>, PlanError>>(
    (acc, patch) =>
      Result.flatMap(acc, (byId) =>
        byId.has(patch.id)
          ? Result.fail(
              new PlanError({
                detail: "declared more than once",
                patch: patch.id,
                problem: "duplicate",
              }),
            )
          : Result.succeed(new Map([...byId, [patch.id, patch]])),
      ),
    Result.succeed(new Map<PatchId, Patch>()),
  );

interface VisitContext {
  readonly byId: ReadonlyMap<PatchId, Patch>;
  readonly state: PlanState;
  readonly visiting: ReadonlySet<PatchId>;
}

const visitPatch = (
  { byId, state, visiting }: VisitContext,
  patch: Patch,
): Result.Result<PlanState, PlanError> => {
  if (state.closure.has(patch.id)) return Result.succeed(state);
  if (visiting.has(patch.id))
    return Result.fail(
      new PlanError({
        detail: "requires itself through its dependencies",
        patch: patch.id,
        problem: "cycle",
      }),
    );
  const nextVisiting = new Set([...visiting, patch.id]);
  const visitedDeps = patch.requires.reduce<
    Result.Result<
      { readonly reached: ReadonlySet<PatchId>; readonly state: PlanState },
      PlanError
    >
  >(
    (acc, id) =>
      Result.flatMap(acc, ({ reached, state: current }) => {
        const dependency = byId.get(id);
        if (dependency === undefined)
          return Result.fail(
            new PlanError({
              detail: `requires undeclared patch ${id}`,
              patch: patch.id,
              problem: "missing-dependency",
            }),
          );
        return Result.map(
          visitPatch(
            { byId, state: current, visiting: nextVisiting },
            dependency,
          ),
          (updated) => ({
            reached: new Set([
              ...reached,
              ...(updated.closure.get(id) ?? []),
              id,
            ]),
            state: updated,
          }),
        );
      }),
    Result.succeed({ reached: new Set<PatchId>(), state }),
  );
  return Result.map(visitedDeps, ({ reached, state: updated }) => ({
    closure: new Map([
      ...updated.closure,
      [
        patch.id,
        updated.order.map(({ id }) => id).filter((id) => reached.has(id)),
      ],
    ]),
    order: [...updated.order, patch],
  }));
};

/**
 * Order patches so dependencies come first, keeping configuration order
 * otherwise. Duplicate identities, unknown dependencies, and cycles are
 * rejected rather than resolved.
 */
export const plan = (
  patches: readonly Patch[],
): Result.Result<Plan, PlanError> =>
  Result.flatMap(indexPatches(patches), (byId) =>
    patches.reduce<Result.Result<PlanState, PlanError>>(
      (acc, patch) =>
        Result.flatMap(acc, (state) =>
          visitPatch({ byId, state, visiting: new Set<PatchId>() }, patch),
        ),
      Result.succeed<PlanState>({
        closure: new Map<PatchId, readonly PatchId[]>(),
        order: [],
      }),
    ),
  );

const findOpenSlot = (
  batches: readonly (readonly Patch[])[],
  from: number,
  limit: number,
): number =>
  batches[from]?.length === limit
    ? findOpenSlot(batches, from + 1, limit)
    : from;

/** Place each patch after its dependencies in the earliest free batch. */
export const settlementBatches = (
  { order }: Plan,
  limit: number,
): readonly (readonly Patch[])[] =>
  order.reduce<{
    readonly batches: readonly (readonly Patch[])[];
    readonly firstFree: number;
    readonly ready: ReadonlyMap<PatchId, number>;
  }>(
    ({ batches, firstFree, ready }, patch) => {
      const earliest = patch.requires.reduce(
        (current, dependency) => Math.max(current, ready.get(dependency) ?? 0),
        firstFree,
      );
      const index = findOpenSlot(batches, earliest, limit);
      const nextBatches =
        index < batches.length
          ? batches.map((batch, slot) =>
              slot === index ? [...batch, patch] : batch,
            )
          : [...batches, [patch]];
      return {
        batches: nextBatches,
        firstFree: findOpenSlot(nextBatches, firstFree, limit),
        ready: new Map([...ready, [patch.id, index + 1]]),
      };
    },
    { batches: [], firstFree: 0, ready: new Map<PatchId, number>() },
  ).batches;
