import { Effect } from "effect";

import { lineageProblem } from "#src/capture/capture";
import { lineage } from "#src/lineage";
import { patchIdTrailer } from "@carry/domain/trailers";
import { isAncestor } from "@carry/git/history";
import { currentBranch, target } from "@carry/git/refs";
import { open } from "@carry/git/repository";

import type { SavePatch } from "./authoring";
import { pushUpdates } from "./policy";
import { asGitFailure, branchRef, fail, planned } from "./support";

/** Print the argument for Git's --trailer before Git signs the commit. */
export const commitTrailer = (
  input: Pick<SavePatch, "config" | "repository">,
) =>
  Effect.gen(function* () {
    const repository = yield* open(input.repository);
    const ref = yield* currentBranch(repository);
    const patch = input.config.patches.find(
      (entry) => branchRef(entry) === ref,
    );
    if (patch === undefined)
      return yield* fail("check out a configured patch branch first");
    return `${patchIdTrailer}: ${patch.id}`;
  }).pipe(asGitFailure);

/** Check pushed objects offline, even when HEAD or another ref is pushed. */
export const checkPush = (
  input: Pick<SavePatch, "config" | "repository"> & {
    readonly updates: string;
    readonly upstreamRef: string;
  },
) =>
  Effect.gen(function* () {
    const updates = pushUpdates(input.updates);
    if (updates === undefined) return yield* fail("malformed pre-push input");
    const plan = yield* planned(input.config);
    const repository = yield* open(input.repository);
    yield* Effect.forEach(
      updates,
      ({ ref, tip }) =>
        Effect.gen(function* () {
          const patch = plan.order.find((entry) => branchRef(entry) === ref);
          if (patch === undefined) return;
          const found = yield* lineage(repository, tip);
          const problem = lineageProblem(patch, plan, found);
          if (problem !== undefined) return yield* fail(problem);
          const upstream = yield* target(repository, input.upstreamRef);
          if (upstream === undefined)
            return yield* fail(
              `missing ${input.upstreamRef}. Run carry patch check first`,
            );
          if (!(yield* isAncestor(repository, found.boundary, upstream)))
            return yield* fail(
              `${patch.branch} is not based on cached upstream. ` +
                "Refresh with carry patch check and rebase",
            );
        }),
      { concurrency: 1, discard: true },
    );
  }).pipe(asGitFailure);
