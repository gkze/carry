/*
 * Bounds on what promotion cannot replay. A patch branch must still hold the
 * revision the refresh applied, and an adapted revision must sit on its
 * derived base, carry its patch's message and author, and change only paths
 * the patch already changes or a regeneration rule covers.
 */
import { Effect } from "effect";

import { patchMessage } from "#src/messages";
import { adaptationReviewReason, inScope } from "#src/replay";
import { carryIdentity } from "#src/run";
import type { Patch } from "@carry/domain/config";
import type { PatchId, Sha } from "@carry/domain/identifiers";
import type { Settlement } from "@carry/domain/settlement";
import {
  changedPaths,
  diffPaths,
  commit as readCommit,
} from "@carry/git/history";
import type { Identity } from "@carry/git/history";

import { invalid, onDerivedBase } from "./replay";
import type { Deriving } from "./replay";

const sameIdentity = (one: Identity, other: Identity) =>
  one.name === other.name &&
  one.email === other.email &&
  one.timestamp === other.timestamp;

/** A settlement whose patch branch tip must match its source revision. */
export interface Revision {
  readonly commit?: Sha;
  readonly patch: PatchId;
  readonly source: Sha;
}

/*
 * The patch branch must still hold the revision the refresh applied, or
 * already hold its new commit when a promotion is being repeated.
 */
export const ownTip = ({ fetched }: Deriving, revision: Revision) => {
  const { commit, patch, source } = revision;
  const tip = fetched.patches.get(patch);
  return tip === source || (commit !== undefined && tip === commit)
    ? Effect.void
    : Effect.fail(
        invalid(
          `${patch}'s branch is at ${tip ?? "nothing"}, not the ` +
            `revision ${source} the refresh applied; refresh again`,
        ),
      );
};

/** Check an adapted revision against the bounds above. */
export const checkAdapted = (
  context: Deriving,
  patch: Patch,
  settlement: Extract<Settlement, { readonly _tag: "Adapted" }>,
) =>
  Effect.gen(function* () {
    const { repository } = context.worktree;
    yield* ownTip(context, settlement);
    const base = yield* onDerivedBase(context, patch.id, settlement.commit);
    const source = yield* readCommit(repository, settlement.source);
    const adapted = yield* readCommit(repository, settlement.commit);
    if (
      adapted.message !== patchMessage(patch.id)(source.message) ||
      !sameIdentity(adapted.author, source.author) ||
      !sameIdentity(adapted.committer, carryIdentity(context.time))
    )
      return yield* invalid(
        `${settlement.commit} is not presented as ${patch.id}`,
      );
    const allowed = yield* changedPaths(repository, settlement.source);
    const outside = (yield* diffPaths(
      repository,
      base,
      settlement.commit,
    )).filter((file) => !inScope(allowed, context.config.regenerate, file));
    const { config, manifest } = context;
    const checks =
      manifest.recoveredFrom === undefined
        ? config
        : { ...config, verify: config.repair?.downstream ?? config.verify };
    const review = adaptationReviewReason(checks, patch, outside);
    if (review !== undefined)
      return yield* invalid(`${patch.id} cannot ship adapted: ${review}`);
  });
