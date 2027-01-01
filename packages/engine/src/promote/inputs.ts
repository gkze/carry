/*
 * What a promotion starts from: the manifest, checked against the plan and the
 * configuration, and the inputs it fetches itself to re-derive every commit it
 * publishes.
 */
import { Effect, Result } from "effect";

import { credentialOption, Credentials } from "#src/credentials";
import { InvalidManifest } from "#src/errors";
import { readTransfer } from "#src/transfer";
import { configDigest } from "@carry/domain/config";
import type { CarryConfig } from "@carry/domain/config";
import { branchRef } from "@carry/domain/identifiers";
import type { PatchId, Sha } from "@carry/domain/identifiers";
import type { Plan } from "@carry/domain/plan";
import {
  checkCoverage,
  checkReviewCoverage,
  isReviewManifest,
} from "@carry/domain/settlement";
import type { PromotionManifest } from "@carry/domain/settlement";
import { fetchRef, fetchRefs } from "@carry/git/refs";
import { open } from "@carry/git/repository";
import type { Repository } from "@carry/git/repository";

export interface PromoteInput {
  readonly config: CarryConfig;
  readonly manifest: PromotionManifest;
  readonly plan: Plan;
  readonly repository: string;
  /** Defaults to the repository's state directory. */
  readonly state?: string;
  /** A transfer repository a refresh in another job wrote. */
  readonly transfer?: string;
}

/** The local ref that holds a fetched promotion input. */
const into = (name: string) => `refs/carry/promote/${name}`;

/** Fetch what derivation needs: upstream, the published branch, patches. */
const fetchInputs = (
  repository: Repository,
  { config }: Pick<PromoteInput, "config">,
) =>
  Effect.gen(function* () {
    const credentials = credentialOption(yield* Credentials);
    const upstream = yield* fetchRef(repository, {
      ...(config.upstream.authenticate ? credentials : {}),
      into: into("upstream"),
      ref: branchRef(config.upstream.branch),
      remote: config.upstream.url,
    });
    const { branch } = config.upstream;
    if (upstream === undefined)
      return yield* new InvalidManifest({
        reason: `${config.upstream.url} has no branch ${branch}`,
      });
    // Upstream and fork fetches share one repository handle and .git/config.
    const publishedRef = branchRef(config.fork.branch);
    const forkRefs = yield* fetchRefs(repository, {
      ...credentials,
      refs: [
        { into: into("published"), ref: publishedRef },
        ...config.patches.map((patch) => ({
          into: into(`patches/${patch.id}`),
          ref: branchRef(patch.branch),
        })),
      ],
      remote: config.fork.remote,
    });
    const published = forkRefs.get(publishedRef);
    const patches = new Map<PatchId, Sha | undefined>(
      config.patches.map((patch) => [
        patch.id,
        forkRefs.get(branchRef(patch.branch)),
      ]),
    );
    return {
      patches,
      upstream,
      ...(published === undefined ? {} : { published }),
    };
  });

/**
 * Check the manifest against the plan and the configuration, open the
 * repository, import a transfer if there is one, and fetch the inputs.
 */
export const readInputs = (input: PromoteInput) =>
  Effect.gen(function* () {
    const { config, manifest } = input;
    const covered = isReviewManifest(manifest)
      ? checkReviewCoverage(input.plan, manifest)
      : checkCoverage(input.plan, manifest);
    if (Result.isFailure(covered))
      return yield* new InvalidManifest({ reason: covered.failure });
    if (manifest.config !== configDigest(config))
      return yield* new InvalidManifest({
        reason: "it was computed under a different configuration",
      });
    const repository = yield* open(input.repository);
    if (input.transfer !== undefined)
      yield* readTransfer(repository, input.transfer);
    const fetched = yield* fetchInputs(repository, input);
    return { fetched, repository };
  });
