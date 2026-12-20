/*
 * Promotion's independent derivation of a manifest. Refresh runs repository
 * code (checks, regeneration commands, a repair agent's edits) that could
 * rewrite its worktrees, refs, or manifest. Promotion runs none of it: it
 * fetches upstream and the patch branches itself and replays every commit it
 * will publish, requiring the result to match the manifest object for object.
 *
 * What promotion cannot re-derive it bounds instead. An adapted revision must
 * sit on its derived base, carry its patch's message and author, and change
 * only paths the patch already changes or a regeneration rule covers. Paths a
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
import { isShipped, proposalOf } from "@carry/domain/settlement";
import type { StackManifest } from "@carry/domain/settlement";
import { isAncestor } from "@carry/git/history";

import { deriving, invalid, replayed } from "./replay";
import type { Derivation, Deriving } from "./replay";
import { checkSettlement } from "./settlement";

export type { Derivation, Fetched } from "./replay";

/** The candidate must be upstream plus the listed stack, each replayed. */
const checkStack = (context: Deriving) =>
  Effect.gen(function* () {
    const { manifest, settled } = context;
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
    yield* Effect.forEach(
      manifest.settlements,
      (settlement) => checkSettlement(context, settlement),
      { concurrency: 1, discard: true },
    );
    yield* checkStack(context);
  });

/** Every commit a manifest names, for transferring it between machines. */
export const manifestCommits = (manifest: StackManifest) => [
  ...new Set([
    manifest.candidate,
    manifest.upstream,
    ...(manifest.previous === undefined ? [] : [manifest.previous]),
    ...manifest.stack.map(({ commit }) => commit),
    ...manifest.settlements.flatMap((entry) => {
      const proposed = proposalOf(entry);
      return [
        ...(isShipped(entry) ? [entry.commit, entry.source] : []),
        ...(proposed === undefined ? [] : [proposed]),
      ];
    }),
  ]),
];
