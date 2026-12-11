/*
 * The fetches that capture makes. Fetch failures are environment problems (a
 * network outage, a missing credential), so they are outages the journal does
 * not record: repeating the run fetches again.
 */
import { Effect } from "effect";

import type { Patch } from "@carry/domain/config";
import { fetchRef } from "@carry/git/refs";
import type { FetchRef } from "@carry/git/refs";
import { isTransientGitError } from "@carry/git/repository";
import type { Repository } from "@carry/git/repository";

import { MissingUpstream } from "./errors";
import { outage } from "./outage";
import { headRef, runRef } from "./run";
import type { RefreshPayload } from "./run";

/**
 * A fetch whose transient transport/network failure is an unrecorded outage;
 * deterministic local or configuration Git errors fail normally.
 */
export const fetchOrDie = (repository: Repository, request: FetchRef) =>
  fetchRef(repository, request).pipe(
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
      ref: headRef(upstream.branch),
      remote: upstream.url,
    });
    if (tip === undefined)
      return yield* new MissingUpstream({
        branch: upstream.branch,
        url: upstream.url,
      });
    return tip;
  });

/** Fetch the published stack branch; `undefined` when it does not exist. */
export const fetchPublished = ({
  credentials,
  payload,
  repository,
}: Fetching) =>
  fetchOrDie(repository, {
    ...credentials,
    into: runRef(payload.run, "previous"),
    ref: headRef(payload.config.fork.branch),
    remote: payload.config.fork.remote,
  });

/** Fetch a patch branch from the fork; `undefined` when it does not exist. */
export const fetchPatch = (
  { credentials, payload, repository }: Fetching,
  patch: Patch,
) =>
  fetchOrDie(repository, {
    ...credentials,
    into: runRef(payload.run, `patches/${patch.id}`),
    ref: headRef(patch.branch),
    remote: payload.config.fork.remote,
  });
