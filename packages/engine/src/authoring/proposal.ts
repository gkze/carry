/*
 * Making a proposed revision of a patch present in the fork checkout, for
 * `acceptProposal` in `authoring.ts`.
 */
import { Effect } from "effect";

import { credentialOption, Credentials } from "#src/credentials";
import { reviewRef } from "#src/promote/promote";
import type { CarryConfig, Patch } from "@carry/domain/config";
import type { Sha } from "@carry/domain/identifiers";
import { hasCommit } from "@carry/git/history";
import { fetchRef } from "@carry/git/refs";
import type { Repository } from "@carry/git/repository";

import { fail } from "./support";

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
    if (yield* hasCommit(repository, proposal)) return;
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
