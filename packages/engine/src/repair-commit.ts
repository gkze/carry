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

import type { Patch } from "@carry/domain/config";
import type { Sha } from "@carry/domain/identifiers";
import {
  changedPaths,
  commit as readCommit,
  diffPaths,
} from "@carry/git/history";
import { commitTree, conflictMarkers, reset } from "@carry/git/worktree";
import type { Worktree } from "@carry/git/worktree";

import { patchMessage } from "./messages";
import type { NeedsRepair } from "./repair-state";
import { rulesFor } from "./replay";
import { committer, keep } from "./run";
import type { RunContext } from "./run";
import { checked } from "./steps";

export type Adoption =
  | {
      readonly _tag: "Adopted";
      readonly commit: Sha;
      /** Why the revision must be reviewed rather than shipped, if it must. */
      readonly review?: string;
    }
  | { readonly _tag: "Rejected"; readonly reason: string };

export interface AdoptInput {
  readonly needs: NeedsRepair;
  readonly patch: Patch;
  /** The repair's final worktree. */
  readonly snapshot: Sha;
  readonly worktree: Worktree;
}

/** Paths an adapted revision may change and still ship. */
export const inScope = (
  allowed: readonly string[],
  rules: Parameters<typeof rulesFor>[0],
  file: string,
) => allowed.includes(file) || rulesFor(rules, file).length > 0;

export const adoptRepair = (context: RunContext, input: AdoptInput) =>
  Effect.gen(function* () {
    const { needs, patch, worktree } = input;
    const { repository } = worktree;
    const { config } = context.payload;
    yield* reset(worktree, input.snapshot);
    const changed = yield* diffPaths(repository, needs.base, input.snapshot);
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
    const result = yield* checked(context, {
      commands: patch.verify,
      commit,
      directory: worktree.directory,
    });
    if (result._tag === "Failed")
      return {
        _tag: "Rejected",
        reason: `the repair fails ${result.command.join(" ")}`,
      } satisfies Adoption;
    const allowed = yield* changedPaths(repository, needs.source);
    const outside = changed
      .filter((file) => !inScope(allowed, config.regenerate, file))
      .join(", ");
    if (outside.length > 0)
      return {
        _tag: "Adopted",
        commit,
        review: `the adaptation changes paths the patch does not: ${outside}`,
      } satisfies Adoption;
    if (patch.verify.length === 0 && config.verify.length === 0)
      return {
        _tag: "Adopted",
        commit,
        review: "no configured check covers the adaptation",
      } satisfies Adoption;
    return { _tag: "Adopted", commit } satisfies Adoption;
  });
