/*
 * What a refresh decided for each patch, and the stack it produced. A manifest
 * is the hand-off between refresh and promotion, which may run in different
 * processes or on different machines, so promotion decodes and re-checks it.
 */
import { Result, Schema } from "effect";

import { ConfigDigest, PatchId, RunId, Sha } from "./identifiers";
import type { Plan } from "./plan";

/**
 * Paths a regeneration command rewrote while replaying a commit, because the
 * replay conflicted only there. Promotion cannot re-run repository code, so it
 * accepts these paths as the refresh wrote them and re-derives the rest.
 */
const regenerated = Schema.optionalKey(Schema.Array(Schema.String));

const shippedFields = {
  /** The patch's own commit, on top of its dependency base. */
  commit: Sha,
  patch: PatchId,
  regenerated,
  /** The patch revision that was applied. */
  source: Sha,
};

/** The current revision applied and passed its checks unchanged. */
export const Accepted = Schema.TaggedStruct("Accepted", shippedFields);

/** A repair engine adapted the current revision, and the result passed. */
export const Adapted = Schema.TaggedStruct("Adapted", {
  ...shippedFields,
  summary: Schema.String,
});

/**
 * The current revision could not ship, so the last revision a published stack
 * carried ships instead. `proposal` holds an adapted revision of a sensitive
 * patch that awaits review.
 */
export const Held = Schema.TaggedStruct("Held", {
  ...shippedFields,
  proposal: Schema.optionalKey(Sha),
  reason: Schema.String,
});

/**
 * A droppable patch, or a droppable dependent of one, left out of this stack.
 * `proposal` keeps a sensitive or out-of-scope adaptation for review even
 * though no revision of the patch shipped.
 */
export const Dropped = Schema.TaggedStruct("Dropped", {
  patch: PatchId,
  proposal: Schema.optionalKey(Sha),
  reason: Schema.String,
});

/**
 * The patch's changes are already present in its base (upstream absorbed them),
 * so no commit is emitted; dependent patches still build on the base.
 */
export const Subsumed = Schema.TaggedStruct("Subsumed", {
  patch: PatchId,
  /** The patch revision whose replay produced no diff against its base. */
  source: Sha,
});

export const Settlement = Schema.Union([
  Accepted,
  Adapted,
  Held,
  Dropped,
  Subsumed,
]);
export type Settlement = typeof Settlement.Type;
export type Shipped = Exclude<
  Settlement,
  { readonly _tag: "Dropped" | "Subsumed" }
>;

export const isShipped = (settlement: Settlement): settlement is Shipped =>
  settlement._tag !== "Dropped" && settlement._tag !== "Subsumed";

/** An adapted revision awaiting review, whatever the patch settled as. */
export const proposalOf = (settlement: Settlement) =>
  settlement._tag === "Held" || settlement._tag === "Dropped"
    ? settlement.proposal
    : undefined;

/** The manifest format; see `CarryConfig` for how formats evolve. */
export const manifestVersion = 1;

export const StackManifest = Schema.Struct({
  /** The published stack's new tip. */
  candidate: Sha,
  /** The {@link configDigest} of the configuration the run used. */
  config: ConfigDigest,
  /** The published branch's tip this stack replaces; absent at first. */
  previous: Schema.optionalKey(Sha),
  recoveredFrom: Schema.optionalKey(Sha),
  run: RunId,
  settlements: Schema.Array(Settlement),
  /** Each shipped patch's commit in the assembled stack, in stack order. */
  stack: Schema.Array(
    Schema.Struct({ commit: Sha, patch: PatchId, regenerated }),
  ),
  upstream: Sha,
  version: Schema.Literal(manifestVersion),
});
export type StackManifest = typeof StackManifest.Type;

/**
 * Why a manifest does not settle every planned patch exactly once in plan
 * order, ship a patch whose dependency was dropped, or list a stack that
 * differs from its shipped settlements; success when it is consistent.
 */
export const checkCoverage = (
  { order, closure }: Plan,
  manifest: StackManifest,
): Result.Result<void, string> => {
  const planned = order.map(({ id }) => id);
  const settled = manifest.settlements.map(({ patch }) => patch);
  if (planned.join("\n") !== settled.join("\n"))
    return Result.fail("settlements do not cover the plan in order");
  const dropped = new Set(
    manifest.settlements
      .filter(({ _tag }) => _tag === "Dropped")
      .map(({ patch }) => patch),
  );
  const shipped = manifest.settlements.filter(isShipped);
  const broken = shipped
    .map(({ patch }) => ({
      missing: closure.get(patch)?.find((id) => dropped.has(id)),
      patch,
    }))
    .find(({ missing }) => missing !== undefined);
  if (broken?.missing !== undefined)
    return Result.fail(
      `${broken.patch} ships without its dropped ${broken.missing}`,
    );
  const listed = manifest.stack.map(({ patch }) => patch).join("\n");
  if (listed !== shipped.map(({ patch }) => patch).join("\n"))
    return Result.fail("stack does not list exactly the shipped patches");
  return Result.void;
};
