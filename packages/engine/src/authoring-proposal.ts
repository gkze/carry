/*
 * Making a proposed revision of a patch present in the fork checkout, for
 * `acceptProposal` in `authoring.ts`.
 */
import { Effect } from "effect";

import type { CarryConfig, Patch } from "@carry/domain/config";
import type { Sha } from "@carry/domain/identifiers";
import { commit as readCommit } from "@carry/git/history";
import { fetchRef } from "@carry/git/refs";
import { isNotFoundGitError } from "@carry/git/repository";
import type { Repository } from "@carry/git/repository";

import { fail } from "./authoring-support";
import { credentialOption, Credentials } from "./credentials";
import { reviewRef } from "./promote";

export interface ProposalRequest {
  readonly config: CarryConfig;
  readonly patch: Patch;
  readonly proposal: Sha;
  readonly repository: Repository;
}

/**
 * Fetch `proposal` from the fork's review branch for `patch` when it is not
 * present locally. Fails when that branch no longer holds the proposal.
 */
export const ensureProposal = ({
  config,
  patch,
  proposal,
  repository,
}: ProposalRequest) =>
  Effect.gen(function* () {
    const present = yield* readCommit(repository, proposal).pipe(
      Effect.as(true),
      Effect.catchIf(isNotFoundGitError, () => Effect.succeed(false)),
    );
    if (present) return;
    const fetched = yield* fetchRef(repository, {
      ...credentialOption(yield* Credentials),
      into: `refs/carry/authoring/review/${patch.id}`,
      ref: reviewRef(patch.id),
      remote: config.fork.remote,
    });
    if (fetched !== proposal)
      return yield* fail(
        `the fork's review branch for ${patch.id} ` +
          `no longer holds ${proposal}`,
      );
  });
