/*
 * Lineage checks for the authoring commands in `authoring.ts`: whether a local
 * patch branch, or a proposed revision of a patch, is one a refresh accepts.
 */
import { Effect } from "effect";

import { lineageProblem } from "#src/capture/capture";
import { lineage } from "#src/lineage";
import type { Patch } from "@carry/domain/config";
import type { Sha } from "@carry/domain/identifiers";
import type { Plan } from "@carry/domain/plan";
import { isAncestor } from "@carry/git/history";
import type { Repository } from "@carry/git/repository";

import { localTip } from "./support";

export interface BranchCheck {
  readonly patch: Patch;
  readonly plan: Plan;
  readonly repository: Repository;
  readonly upstream: Sha;
}

/** What a refresh would refuse about the local branch of one patch. */
export const checkBranch = ({
  patch,
  plan,
  repository,
  upstream,
}: BranchCheck) =>
  Effect.gen(function* () {
    const tip = yield* localTip(repository, patch);
    if (tip === undefined)
      return {
        patch: patch.id,
        problem: `branch ${patch.branch} does not exist`,
      };
    const found = yield* lineage(repository, tip);
    const problem = lineageProblem(patch, plan, found);
    if (problem !== undefined) return { patch: patch.id, problem };
    if (!(yield* isAncestor(repository, found.boundary, upstream)))
      return {
        patch: patch.id,
        problem: `${patch.branch} is not based on upstream; rebase it`,
      };
    return { patch: patch.id };
  });

export interface RevisionCheck {
  readonly patch: Patch;
  readonly plan: Plan;
  readonly repository: Repository;
  readonly revision: Sha;
}

/** Why `revision` is not a well-formed revision of `patch`, if it is not. */
export const revisionProblem = ({
  patch,
  plan,
  repository,
  revision,
}: RevisionCheck) =>
  lineage(repository, revision).pipe(
    Effect.map((found) => lineageProblem(patch, plan, found)),
  );
