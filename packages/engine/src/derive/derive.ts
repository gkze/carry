/*
 * Promotion's independent derivation of a manifest. Refresh runs repository
 * code (checks, regeneration commands, a repair agent's edits) that could
 * rewrite its worktrees, refs, or manifest. Promotion runs none of it: it
 * fetches upstream and the patch branches itself and replays every commit it
 * will publish, requiring the result to match the manifest object for object.
 *
 * What promotion cannot re-derive it bounds instead. An adapted revision must
 * sit on its derived base, carry its patch's message and author, and change
 * only paths the patch or its repair or regeneration rules cover. Paths a
 * regeneration command rewrote are taken as the refresh wrote them, and only
 * where a replay actually conflicted in a path a rule covers. Checks are the
 * refresh's attestation; promotion cannot re-run them without running
 * repository code.
 */
import { Effect } from "effect";

import { lineage } from "#src/lineage";
import { stackMessage } from "#src/messages";
import { applyStrip } from "#src/replay";
import { carryIdentity } from "#src/run";
import type { PatchId, Sha } from "@carry/domain/identifiers";
import {
  isReviewManifest,
  isShipped,
  proposalOf,
} from "@carry/domain/settlement";
import type {
  PromotionManifest,
  ReviewManifest,
  StackManifest,
} from "@carry/domain/settlement";
import { isAncestor } from "@carry/git/history";

import { deriving, invalid, replayed } from "./replay";
import type { Derivation, Deriving } from "./replay";
import { checkProposal, checkSettlement } from "./settlement";

export type { Derivation, Fetched } from "./replay";

/** The candidate must be upstream plus the listed stack, each replayed. */
const checkStack = (context: Deriving, manifest: StackManifest) =>
  Effect.gen(function* () {
    const { settled } = context;
    if (
      manifest.recoveredFrom !== undefined &&
      (manifest.previous !== manifest.recoveredFrom ||
        context.config.repair?.downstream === undefined ||
        manifest.candidate === manifest.previous)
    )
      return yield* invalid("invalid downstream recovery predecessor");
    const { boundary, commits } = yield* lineage(
      context.worktree.repository,
      manifest.candidate,
    );
    const walked = commits.toReversed();
    if (
      boundary !== manifest.upstream ||
      walked.map(({ id }) => id).join(",") !==
        manifest.stack.map(({ commit }) => commit).join(",")
    )
      return yield* invalid(
        "the candidate is not upstream plus the listed stack",
      );
    const tip = yield* Effect.reduce(
      manifest.stack,
      () => manifest.upstream,
      (currentTip, entry) =>
        Effect.gen(function* () {
          const settlement = settled.get(entry.patch);
          if (settlement === undefined || !isShipped(settlement))
            return yield* invalid(
              `the stack lists ${entry.patch}, which is not shipped`,
            );
          const derived = yield* replayed(context, {
            allowed: entry.regenerated ?? [],
            base: currentTip,
            claimed: entry.commit,
            commit: settlement.commit,
            message: stackMessage(settlement.commit),
          });
          if (derived !== entry.commit)
            return yield* invalid(
              `${entry.commit} is not ${entry.patch} replayed onto the stack`,
            );
          return entry.commit;
        }),
    );
    const expectedCandidate = yield* applyStrip({
      base: tip,
      identity: carryIdentity(context.time),
      keep: () => Effect.void,
      paths: context.config.strip,
      worktree: context.worktree,
    });
    if (expectedCandidate !== manifest.candidate)
      return yield* invalid(
        `${manifest.candidate} does not match the derived stack candidate`,
      );
  });

const checkReviewProposals = (context: Deriving, manifest: ReviewManifest) =>
  Effect.forEach(
    manifest.proposals,
    (item) =>
      Effect.gen(function* () {
        if (!context.patches.has(item.patch))
          return yield* invalid(`${item.patch} is not configured`);
        const base = yield* checkProposal(context, item.patch, item.proposal);
        if (base !== item.base)
          return yield* invalid(
            `proposal ${item.proposal} base ${base} ` +
              `does not match ${item.base}`,
          );
        return [item.patch, base] as const;
      }),
    { concurrency: 1 },
  );

export const derive = (input: Derivation) =>
  Effect.gen(function* () {
    const { config, fetched, manifest, worktree } = input;
    if (
      !(yield* isAncestor(
        worktree.repository,
        manifest.upstream,
        fetched.upstream,
      ))
    )
      return yield* invalid(
        `upstream ${manifest.upstream} is not in the history of ` +
          `${config.upstream.url} ${config.upstream.branch}`,
      );
    const context = yield* deriving(input);
    // Settlement derivation reuses one worktree, so checks stay sequential.
    const settledBases = yield* Effect.forEach(
      manifest.settlements,
      (settlement) =>
        checkSettlement(context, settlement).pipe(
          Effect.map((base) =>
            base === undefined
              ? undefined
              : ([settlement.patch, base] as const),
          ),
        ),
      { concurrency: 1 },
    );
    const baseEntries = settledBases.filter(
      (entry): entry is readonly [PatchId, Sha] => entry !== undefined,
    );
    if (isReviewManifest(manifest)) {
      const verified = yield* checkReviewProposals(context, manifest);
      return new Map<PatchId, Sha>([...baseEntries, ...verified]);
    }
    yield* checkStack(context, manifest);
    return new Map<PatchId, Sha>(baseEntries);
  });

/** Every commit a manifest names, for transferring it between machines. */
export const manifestCommits = (manifest: PromotionManifest) => [
  ...new Set([
    ...(isReviewManifest(manifest)
      ? manifest.proposals.flatMap(({ base, proposal }) => [base, proposal])
      : [manifest.candidate, ...manifest.stack.map(({ commit }) => commit)]),
    manifest.upstream,
    ...(manifest.previous === undefined ? [] : [manifest.previous]),
    ...manifest.settlements.flatMap((entry) => {
      const proposed = proposalOf(entry);
      return [
        ...(isShipped(entry) ? [entry.commit, entry.source] : []),
        ...(proposed === undefined ? [] : [proposed]),
      ];
    }),
  ]),
];
