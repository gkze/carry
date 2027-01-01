/*
 * Promotion publishes a refreshed stack. It trusts nothing the refresh wrote:
 * the manifest is re-checked against the plan and the configuration, every
 * commit it publishes is re-derived from inputs promotion fetches itself (see
 * `derive.ts`), and the remote is re-read before publication.
 *
 * A replaced published tip is kept under `refs/carry/backups/`, named so the
 * newest sort last; backups beyond the configured retention are deleted in the
 * same transaction.
 */
import { Effect } from "effect";

import {
  asGitFailure,
  ForkAdvanced,
  InvalidManifest,
  PromotionRejected,
} from "#src/errors";
import { RefTransaction } from "#src/transaction";
import type { Guarantee, RefChange } from "#src/transaction";
import { branchRef } from "@carry/domain/identifiers";
import type { Sha } from "@carry/domain/identifiers";
import { isReviewManifest } from "@carry/domain/settlement";
import type { ReviewManifest, StackManifest } from "@carry/domain/settlement";
import { commit as readCommit } from "@carry/git/history";

import { deriveCandidate } from "./derive";
import { readInputs } from "./inputs";
import type { PromoteInput } from "./inputs";
import {
  backupPrefix,
  backupRef,
  directBackup,
  expiredBackups,
  plannedChanges,
  refTargets,
  reviewRefTargets,
  transitionChanges,
} from "./refs";

export type { PromoteInput } from "./inputs";
export { backupPrefix, backupRef, reviewBaseRef, reviewRef } from "./refs";

export type Promotion =
  | { readonly _tag: "AlreadyPromoted"; readonly candidate?: Sha }
  | {
      readonly _tag: "Promoted";
      readonly candidate?: Sha;
      readonly guarantee: Guarantee;
      readonly refs: readonly RefChange[];
    };

const checkPublished = (
  manifest: Pick<StackManifest, "candidate" | "previous">,
  found: Sha | undefined,
) =>
  found === manifest.previous || found === manifest.candidate
    ? Effect.void
    : Effect.fail(
        new ForkAdvanced({
          ...(manifest.previous === undefined
            ? {}
            : { expected: manifest.previous }),
          ...(found === undefined ? {} : { found }),
        }),
      );

const replacement = (
  repository: Parameters<typeof readCommit>[0],
  candidate: Sha,
  previous: Sha | undefined,
) =>
  Effect.gen(function* () {
    if (previous === undefined || previous === candidate) return;
    const prior = yield* readCommit(repository, previous);
    return {
      ref: backupRef(previous, prior.committer.timestamp),
      to: previous,
    };
  });

/** Confirm the predecessor before a checked push can move publication. */
const recordTransition = (
  { prefix, marker }: { readonly prefix: string; readonly marker: string },
  to: Sha,
  transitions: ReadonlyMap<string, Sha>,
) =>
  Effect.gen(function* () {
    const transaction = yield* RefTransaction;
    const prepare = transitionChanges({ marker, prefix }, to, transitions);
    if (prepare.length > 0) yield* transaction.apply(prepare);
    const confirmed = yield* transaction.list(prefix);
    if (confirmed.get(marker) !== to)
      return yield* new PromotionRejected({
        reason: "could not confirm publication transition",
      });
  });

const promoteReviews = (
  input: PromoteInput & {
    readonly manifest: ReviewManifest;
    readonly state: string;
  },
) =>
  Effect.gen(function* () {
    const { manifest } = input;
    const { fetched, repository } = yield* readInputs(input);
    if (fetched.published !== manifest.previous)
      return yield* new ForkAdvanced({
        ...(manifest.previous === undefined
          ? {}
          : { expected: manifest.previous }),
        ...(fetched.published === undefined
          ? {}
          : { found: fetched.published }),
      });
    const transaction = yield* RefTransaction;
    yield* deriveCandidate(repository, input.state, { ...input, fetched });
    const targets = reviewRefTargets(manifest);
    const current = yield* transaction.read(targets.map(({ ref }) => ref));
    const refs = plannedChanges(targets, current);
    if (refs.length === 0) {
      const unchanged: Promotion = { _tag: "AlreadyPromoted" };
      return unchanged;
    }
    yield* transaction.apply(refs);
    const promoted: Promotion = {
      _tag: "Promoted",
      guarantee: transaction.guarantee,
      refs,
    };
    return promoted;
  });

/**
 * Publish `manifest`. The published branch must be where the refresh found it
 * or already at the candidate; refs already at their target are left alone, so
 * a promotion interrupted after some refs moved can be repeated. Promoting a
 * stack whose every ref is in place is a successful no-op.
 */
export const promote = (input: PromoteInput & { readonly state: string }) =>
  Effect.gen(function* () {
    const { config, manifest } = input;
    if (isReviewManifest(manifest))
      return yield* promoteReviews({ ...input, manifest });
    const { fetched, repository } = yield* readInputs(input);
    const published = branchRef(config.fork.branch);
    yield* checkPublished(manifest, fetched.published);
    const transaction = yield* RefTransaction;
    const existing = yield* transaction.list(backupPrefix);
    // Both lists use the same transaction scratch refs: read them serially.
    const branchKey = encodeURIComponent(config.fork.branch);
    const prefix = `refs/carry/transitions/${branchKey}/`;
    const marker = `${prefix}${manifest.candidate}`;
    const transitions =
      transaction.guarantee === "checked"
        ? yield* transaction.list(prefix)
        : undefined;
    const recorded = transitions?.get(marker);
    const retry = fetched.published === manifest.candidate;
    const previous =
      transitions === undefined
        ? manifest.previous
        : directBackup(manifest, fetched.published, recorded);
    if (
      previous === false ||
      (transitions === undefined &&
        retry &&
        previous !== undefined &&
        previous !== manifest.candidate &&
        ![...existing.values()].includes(previous))
    )
      return yield* new InvalidManifest({
        reason:
          `previous tip ${manifest.previous} is not verified ` +
          "by the remote",
      });
    const proposalBases = yield* deriveCandidate(repository, input.state, {
      ...input,
      fetched,
    });
    const backup = yield* replacement(repository, manifest.candidate, previous);
    const targets = refTargets({ config, manifest }, backup, proposalBases);
    const current = yield* transaction.read(targets.map(({ ref }) => ref));
    // Do not carry evidence from one publication into another.
    if (current.get(published) !== fetched.published)
      return yield* new PromotionRejected({
        reason: "published branch moved during promotion",
      });

    if (transitions !== undefined && !retry)
      yield* recordTransition(
        { marker, prefix },
        fetched.published ?? manifest.candidate,
        transitions,
      );
    const refs = [
      ...plannedChanges(targets, current),
      ...(transitions !== undefined && retry && recorded === undefined
        ? []
        : expiredBackups(existing, backup?.ref, config.retention.backups)),
    ];
    if (refs.length === 0)
      return {
        _tag: "AlreadyPromoted",
        candidate: manifest.candidate,
      } satisfies Promotion;
    yield* transaction.apply(refs);
    return {
      _tag: "Promoted",
      candidate: manifest.candidate,
      guarantee: transaction.guarantee,
      refs,
    } satisfies Promotion;
  }).pipe(asGitFailure);
