/*
 * Adopting what a repair left: restore its final snapshot, refuse conflict
 * markers the repair added anywhere, commit the tree as the patch's revision
 * on its base, and run the patch's checks. The agent's own claim of success is
 * never trusted alone.
 *
 * An adopted revision ships only within the patch's scope: the paths its
 * current revision changes, plus paths a regeneration rule covers. A revision
 * that changes anything else, or that no configured check covers, is proposed
 * for review instead, because nothing but the model vouches for it.
 */
import { Effect } from "effect";

import { patchMessage } from "#src/messages";
import { adaptationReviewReason, inScope } from "#src/replay";
import { committer, keep, workspace } from "#src/run";
import type { RunContext } from "#src/run";
import { checked } from "#src/steps";
import type { Patch } from "@carry/domain/config";
import {
  changedPaths,
  commit as readCommit,
  diffPaths,
} from "@carry/git/history";
import { commitTree, conflictMarkers, reset } from "@carry/git/worktree";

import type { Adoption, NeedsRepair } from "./state";
import { verificationPlan, deltaRejection } from "./verification";

export interface AdoptInput {
  readonly needs: NeedsRepair;
  readonly patch: Patch;
  /** The repair's final worktree. */
  readonly snapshot: NeedsRepair["snapshot"];
}

export const adoptRepair = (context: RunContext, input: AdoptInput) =>
  Effect.gen(function* () {
    const { needs, patch } = input;
    const { worktree } = yield* workspace(
      context,
      `patch-${patch.id}`,
      context.capture.upstream,
    );
    const { repository } = worktree;
    const { config } = context.payload;
    yield* reset(worktree, input.snapshot);
    const changed = yield* diffPaths(repository, needs.base, input.snapshot);
    const reason = deltaRejection(changed);
    if (reason !== undefined)
      return { _tag: "Rejected", reason } satisfies Adoption;
    const marked = yield* conflictMarkers(worktree, needs.base, changed);
    if (marked.length > 0)
      return {
        _tag: "Rejected",
        reason: `the repair left markers in ${marked.join(", ")}`,
      } satisfies Adoption;
    const original = yield* readCommit(repository, needs.source);
    const repaired = yield* readCommit(repository, input.snapshot);
    const commit = yield* commitTree(worktree, {
      author: original.author,
      committer: committer(context),
      message: patchMessage(patch.id)(original.message),
      parent: needs.base,
      tree: repaired.treeId,
    });
    yield* keep(repository, context.payload.run, commit);
    const plan = verificationPlan(patch);
    const result = yield* checked(context, {
      commands: plan.checks,
      commit,
      directory: worktree.directory,
      workflows: plan.workflows,
    });
    if (result._tag === "Failed")
      return { ...result, _tag: "VerificationFailed" } satisfies Adoption;
    const allowed = yield* changedPaths(repository, needs.source);
    const outside = changed.filter(
      (file) => !inScope(allowed, config.regenerate, file),
    );
    const review = adaptationReviewReason(config, patch, outside);
    return {
      _tag: "Adopted",
      commit,
      ...(review === undefined ? {} : { review }),
    } satisfies Adoption;
  });
