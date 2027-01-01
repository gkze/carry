/*
 * Writing and maintaining patch branches by hand. Each command works on the
 * fork checkout's local branches and leaves pushing to the author:
 *
 * - `newPatch` starts a patch branch on its base: upstream, or the branch of
 *   the dependency every other dependency is already under.
 * - `savePatch` gives a branch's tip commit its `Patch-Id` trailer.
 * - `checkPatches` reports what a refresh would refuse about each branch.
 * - `acceptProposal` moves a patch branch to an adapted revision that awaited
 *   review, after checking it is a well-formed revision of that patch.
 */
import { Effect } from "effect";

import type { CarryConfig } from "@carry/domain/config";
import type { PatchId } from "@carry/domain/identifiers";
import { isReviewManifest, proposalOf } from "@carry/domain/settlement";
import type { PromotionManifest } from "@carry/domain/settlement";
import { commit as readCommit, createCommit, parent } from "@carry/git/history";
import { setRef } from "@carry/git/refs";
import { open } from "@carry/git/repository";

import { checkBranch, revisionProblem } from "./lineage";
import { ensureProposal } from "./proposal";
import {
  asGitFailure,
  branchRef,
  configured,
  fail,
  fetchUpstream,
  localTip,
  patchBase,
  patchMessage,
  planned,
} from "./support";

export interface NewPatch {
  readonly config: CarryConfig;
  readonly id: PatchId;
  readonly repository: string;
}

/**
 * Create a configured patch's branch on its base. A patch with dependencies
 * starts on the branch of the dependency that already includes the others.
 */
export const newPatch = (input: NewPatch) =>
  Effect.gen(function* () {
    const { config } = input;
    const patch = yield* configured(config, input.id);
    const plan = yield* planned(config);
    const repository = yield* open(input.repository);
    if ((yield* localTip(repository, patch)) !== undefined)
      return yield* fail(`branch ${patch.branch} already exists`);
    const base = yield* patchBase({ config, patch, plan, repository });
    yield* setRef(repository, branchRef(patch), base);
    return { base, branch: patch.branch };
  }).pipe(asGitFailure);

export interface SavePatch {
  readonly config: CarryConfig;
  readonly id: PatchId;
  readonly repository: string;
}

/**
 * Rewrite the tip of a patch's branch so its message carries exactly its
 * `Patch-Id` trailer. The tree, parents, and identities are unchanged.
 */
export const savePatch = (input: SavePatch) =>
  Effect.gen(function* () {
    const patch = yield* configured(input.config, input.id);
    const repository = yield* open(input.repository);
    const tip = yield* localTip(repository, patch);
    if (tip === undefined)
      return yield* fail(`branch ${patch.branch} does not exist`);
    const current = yield* readCommit(repository, tip);
    const message = patchMessage(patch.id)(current.message);
    if (message === current.message) return { changed: false, commit: tip };
    const below = yield* parent(repository, tip);
    const saved = yield* createCommit(repository, {
      author: current.author,
      committer: current.committer,
      message,
      parents: [below],
      tree: current.treeId,
    });
    yield* setRef(repository, branchRef(patch), saved);
    return { changed: true, commit: saved };
  }).pipe(asGitFailure);

export interface PatchReport {
  readonly patch: PatchId;
  /** Absent when a refresh would accept the branch. */
  readonly problem?: string;
}

/** What a refresh would refuse about each local patch branch. */
export const checkPatches = (input: {
  readonly config: CarryConfig;
  readonly repository: string;
}) =>
  Effect.gen(function* () {
    const plan = yield* planned(input.config);
    const repository = yield* open(input.repository);
    const upstream = yield* fetchUpstream(repository, input.config);
    return yield* Effect.all(
      plan.order.map((patch) =>
        checkBranch({ patch, plan, repository, upstream }),
      ),
    );
  }).pipe(asGitFailure);

export interface AcceptProposal {
  readonly config: CarryConfig;
  readonly id: PatchId;
  readonly manifest: PromotionManifest;
  readonly repository: string;
}

/**
 * Move a patch's local branch to the adapted revision a refresh proposed for
 * review. The revision is fetched from the fork's review branch when it is not
 * present locally. Returns the branch's previous tip, so the author can restore
 * it.
 */
export const acceptProposal = (input: AcceptProposal) =>
  Effect.gen(function* () {
    const { config, manifest } = input;
    const patch = yield* configured(config, input.id);
    const plan = yield* planned(config);
    const proposal = isReviewManifest(manifest)
      ? manifest.proposals.find((entry) => entry.patch === patch.id)?.proposal
      : (() => {
          const settlement = manifest.settlements.find(
            (entry) => entry.patch === patch.id,
          );
          return settlement === undefined ? undefined : proposalOf(settlement);
        })();
    if (proposal === undefined)
      return yield* fail(
        `run ${manifest.run} proposed nothing for ${patch.id}`,
      );
    const repository = yield* open(input.repository);
    yield* ensureProposal({ config, patch, proposal, repository });
    const problem = yield* revisionProblem({
      patch,
      plan,
      repository,
      revision: proposal,
    });
    if (problem !== undefined) return yield* fail(problem);
    const previous = yield* localTip(repository, patch);
    yield* setRef(repository, branchRef(patch), proposal);
    return { branch: patch.branch, commit: proposal, previous };
  }).pipe(asGitFailure);
