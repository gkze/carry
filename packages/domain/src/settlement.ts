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

/** One adapted revision awaiting human review on its derived base. */
export const ReviewProposal = Schema.Struct({
  /** The proposal's parent commit (upstream plus settled dependencies). */
  base: Sha,
  patch: PatchId,
  /** The adapted commit carrying `Patch-Id: <patch>`. */
  proposal: Sha,
  reason: Schema.String,
});
export type ReviewProposal = typeof ReviewProposal.Type;

/**
 * A review-only hand-off written when a refresh could not assemble a stack, so
 * promotion can still publish `carry/review/<id>` and `carry/review-base/<id>`
 * refs after re-verifying every proposal.
 */
export const ReviewManifest = Schema.Struct({
  config: ConfigDigest,
  previous: Schema.optionalKey(Sha),
  proposals: Schema.NonEmptyArray(ReviewProposal),
  run: RunId,
  settlements: Schema.Array(Settlement),
  upstream: Sha,
  version: Schema.Literal(manifestVersion),
});
export type ReviewManifest = typeof ReviewManifest.Type;

/** Either a full stack manifest or a review-only manifest. */
export const PromotionManifest = Schema.Union([StackManifest, ReviewManifest]);
export type PromotionManifest = typeof PromotionManifest.Type;

export const isReviewManifest = (
  manifest: PromotionManifest,
): manifest is ReviewManifest => !("candidate" in manifest);

const firstFailure = (
  checks: readonly (string | undefined)[],
): Result.Result<void, string> => {
  const reason = checks.find((item) => item !== undefined);
  return reason === undefined ? Result.void : Result.fail(reason);
};

const duplicateId = (ids: readonly PatchId[]) =>
  ids.find((id, index) => ids.indexOf(id) !== index);

const outOfPlanOrder = (
  ids: readonly PatchId[],
  rank: ReadonlyMap<PatchId, number>,
) =>
  ids.some((id, index) => {
    const prior = ids[index - 1];
    return (
      prior !== undefined && (rank.get(id) ?? -1) < (rank.get(prior) ?? -1)
    );
  });

/**
 * Why a review manifest is inconsistent with the plan (unknown or duplicate
 * patches, out-of-order settlements, missing dependencies for a proposal, or
 * proposal mismatch with a recorded settlement).
 */
export const checkReviewCoverage = (
  { order, closure }: Plan,
  manifest: ReviewManifest,
): Result.Result<void, string> => {
  const rank = new Map(order.map(({ id }, index) => [id, index]));
  const settlementIds = manifest.settlements.map(({ patch }) => patch);
  const proposalIds = manifest.proposals.map(({ patch }) => patch);
  const settled = new Map(
    manifest.settlements.map((entry) => [entry.patch, entry]),
  );
  const unknownSettlement = settlementIds.find((id) => !rank.has(id));
  const duplicateSettlement = duplicateId(settlementIds);
  const unknownProposal = proposalIds.find((id) => !rank.has(id));
  const duplicateProposal = duplicateId(proposalIds);
  const mismatchedProposal = manifest.proposals.find((item) => {
    const existing = settled.get(item.patch);
    return existing !== undefined && proposalOf(existing) !== item.proposal;
  });
  const missingDependency = manifest.proposals
    .map(({ patch }) => ({
      missing: closure.get(patch)?.find((dependency) => {
        const entry = settled.get(dependency);
        return (
          entry === undefined ||
          (!isShipped(entry) && entry._tag !== "Subsumed")
        );
      }),
      patch,
    }))
    .find(({ missing }) => missing !== undefined);
  return firstFailure([
    unknownSettlement === undefined
      ? undefined
      : `${unknownSettlement} is not in the plan`,
    duplicateSettlement === undefined
      ? undefined
      : `duplicate settlement for ${duplicateSettlement}`,
    outOfPlanOrder(settlementIds, rank)
      ? "settlements are not in plan order"
      : undefined,
    unknownProposal === undefined
      ? undefined
      : `${unknownProposal} is not in the plan`,
    duplicateProposal === undefined
      ? undefined
      : `duplicate review proposal for ${duplicateProposal}`,
    mismatchedProposal === undefined
      ? undefined
      : `review proposal for ${mismatchedProposal.patch} ` +
        "disagrees with its settlement",
    missingDependency?.missing === undefined
      ? undefined
      : `${missingDependency.patch} proposal is missing ` +
        `settled dependency ${missingDependency.missing}`,
  ]);
};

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
  const listed = manifest.stack.map(({ patch }) => patch).join("\n");
  return firstFailure([
    planned.join("\n") === settled.join("\n")
      ? undefined
      : "settlements do not cover the plan in order",
    broken?.missing === undefined
      ? undefined
      : `${broken.patch} ships without its dropped ${broken.missing}`,
    listed === shipped.map(({ patch }) => patch).join("\n")
      ? undefined
      : "stack does not list exactly the shipped patches",
  ]);
};
