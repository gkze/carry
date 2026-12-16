/*
 * The fetches that capture makes. Fetch failures are environment problems (a
 * network outage, a missing credential), so they are outages the journal does
 * not record: repeating the run fetches again.
 */
import { Effect } from "effect";

import { MissingUpstream } from "#src/errors";
import { outage } from "#src/outage";
import { runRef } from "#src/run";
import type { RefreshPayload } from "#src/run";
import type { Patch } from "@carry/domain/config";
import { branchRef } from "@carry/domain/identifiers";
import type { PatchId, Sha } from "@carry/domain/identifiers";
import { fetchRef, fetchRefs } from "@carry/git/refs";
import type { FetchRef, FetchRefs } from "@carry/git/refs";
import { isTransientGitError } from "@carry/git/repository";
import type { Repository } from "@carry/git/repository";

/**
 * A fetch whose transient transport/network failure is an unrecorded outage;
 * deterministic local or configuration Git errors fail normally.
 */
export const fetchOrDie = (repository: Repository, request: FetchRef) =>
  fetchRef(repository, request).pipe(
    Effect.catchIf(isTransientGitError, (error) => outage(error.message)),
  );

const fetchManyOrDie = (repository: Repository, request: FetchRefs) =>
  fetchRefs(repository, request).pipe(
    Effect.catchIf(isTransientGitError, (error) => outage(error.message)),
  );

/** What every capture fetch needs. */
export interface Fetching {
  readonly credentials: Pick<FetchRef, "credential">;
  readonly payload: RefreshPayload;
  readonly repository: Repository;
}

/**
 * Fetch the upstream branch into the run's refs. A missing upstream branch is a
 * journaled failure.
 */
export const fetchUpstream = ({ credentials, payload, repository }: Fetching) =>
  Effect.gen(function* () {
    const { upstream } = payload.config;
    const tip = yield* fetchOrDie(repository, {
      ...(upstream.authenticate ? credentials : {}),
      into: runRef(payload.run, "upstream"),
      ref: branchRef(upstream.branch),
      remote: upstream.url,
    });
    if (tip === undefined)
      return yield* new MissingUpstream({
        branch: upstream.branch,
        url: upstream.url,
      });
    return tip;
  });

/**
 * Fetch the published branch and every planned patch branch from the fork in
 * one batched `remote.fetch` round-trip.
 */
export const fetchForkRefs = (
  { credentials, payload, repository }: Fetching,
  patches: readonly Patch[],
) => {
  const publishedRef = branchRef(payload.config.fork.branch);
  return fetchManyOrDie(repository, {
    ...credentials,
    refs: [
      { into: runRef(payload.run, "previous"), ref: publishedRef },
      ...patches.map((patch) => ({
        into: runRef(payload.run, `patches/${patch.id}`),
        ref: branchRef(patch.branch),
      })),
    ],
    remote: payload.config.fork.remote,
  }).pipe(
    Effect.map((resolved) => ({
      patches: new Map<PatchId, Sha | undefined>(
        patches.map((patch) => [
          patch.id,
          resolved.get(branchRef(patch.branch)),
        ]),
      ),
      previous: resolved.get(publishedRef),
    })),
  );
};
