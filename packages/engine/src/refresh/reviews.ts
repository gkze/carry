/*
 * Capturing review-gated adaptations from a blocked refresh so promotion can
 * still publish `carry/review/<id>` and `carry/review-base/<id>` refs.
 */
import { Effect } from "effect";

import type { RefreshError } from "#src/errors";
import { reviewsPath, writeReviewManifest } from "#src/files";
import type { Capture, RefreshPayload } from "#src/run";
import { configDigest } from "@carry/domain/config";
import type { PatchId, Sha } from "@carry/domain/identifiers";
import { manifestVersion, proposalOf } from "@carry/domain/settlement";
import type { ReviewProposal, Settlement } from "@carry/domain/settlement";
import { parent } from "@carry/git/history";
import { open } from "@carry/git/repository";

interface PendingProposal {
  readonly patch: PatchId;
  readonly proposal: Sha;
  readonly reason: string;
}

const collectProposals = (
  settlements: readonly Settlement[],
  error: RefreshError,
): readonly PendingProposal[] => {
  const fromSettlements = settlements.flatMap<PendingProposal>((entry) => {
    const proposal = proposalOf(entry);
    return proposal !== undefined &&
      (entry._tag === "Held" || entry._tag === "Dropped")
      ? [{ patch: entry.patch, proposal, reason: entry.reason }]
      : [];
  });
  const seen = new Set(fromSettlements.map(({ patch }) => patch));
  return error._tag === "PatchBlocked" &&
    error.proposal !== undefined &&
    !seen.has(error.patch)
    ? [
        ...fromSettlements,
        { patch: error.patch, proposal: error.proposal, reason: error.reason },
      ]
    : fromSettlements;
};

export interface BlockedReviewsInput {
  readonly capture: Capture;
  readonly error: RefreshError;
  readonly payload: RefreshPayload;
  readonly settlements: readonly Settlement[];
}

const isReviewableFailure = (error: RefreshError) =>
  error._tag === "PatchBlocked" ||
  error._tag === "StackConflict" ||
  error._tag === "StackRejected";

export const writeBlockedReviews = ({
  capture,
  error,
  payload,
  settlements,
}: BlockedReviewsInput) =>
  Effect.gen(function* () {
    if (!isReviewableFailure(error)) return;
    const pending = collectProposals(settlements, error);
    if (pending.length === 0) return;
    const repository = yield* open(payload.repository);
    const resolved = yield* Effect.forEach(
      pending,
      (item) =>
        parent(repository, item.proposal).pipe(
          Effect.map((base): ReviewProposal => ({ ...item, base })),
        ),
      { concurrency: 1 },
    );
    const [first, ...rest] = resolved;
    if (first === undefined) return;
    yield* writeReviewManifest(reviewsPath(payload.state, payload.run), {
      config: configDigest(payload.config),
      ...(capture.previous === undefined ? {} : { previous: capture.previous }),
      proposals: [first, ...rest],
      run: payload.run,
      settlements: [...settlements],
      upstream: capture.upstream,
      version: manifestVersion,
    });
  }).pipe(Effect.ignore);
