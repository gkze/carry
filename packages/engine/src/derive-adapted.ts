/*
 * Bounds on what promotion cannot replay. A patch branch must still hold the
 * revision the refresh applied, and an adapted revision must sit on its
 * derived base, carry its patch's message and author, and change only paths
 * the patch already changes or a regeneration rule covers.
 */
import { Effect } from "effect";

import type { Patch } from "@carry/domain/config";
import type { PatchId, Sha } from "@carry/domain/identifiers";
import type { Settlement } from "@carry/domain/settlement";
import {
  changedPaths,
  diffPaths,
  commit as readCommit,
} from "@carry/git/history";
import type { Identity } from "@carry/git/history";

import { invalid, onDerivedBase } from "./derive-replay";
import type { Deriving } from "./derive-replay";
import { patchMessage } from "./messages";
import { inScope } from "./repair-commit";
import { carryIdentity } from "./run";

const sameIdentity = (one: Identity, other: Identity) =>
  one.name === other.name &&
  one.email === other.email &&
  one.timestamp === other.timestamp;

/** A settlement that ships a new revision of its patch branch. */
export interface Revision {
  readonly commit: Sha;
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
  return tip === source || tip === commit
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
    if (outside.length > 0)
      return yield* invalid(
        `${patch.id}'s adaptation changes ${outside.join(", ")}, ` +
          "which the patch does not",
      );
    if (patch.sensitive)
      return yield* invalid(`${patch.id} is sensitive but shipped adapted`);
  });
