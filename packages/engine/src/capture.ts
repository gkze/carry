/*
 * Capture fixes a run's inputs: the upstream tip, the published tip, and each
 * patch's current revision. It checks that every patch branch carries exactly
 * one own commit above its dependencies and an upstream base.
 *
 * A patch's base must be in upstream's history, or, when upstream rewrote its
 * history, in the history the published stack was built on. Fetch failures
 * are environment problems (a network outage, a missing credential), so they
 * are outages the journal does not record: repeating the run fetches again.
 */
import { Effect } from "effect";

import { configDigest } from "@carry/domain/config";
import type { Plan } from "@carry/domain/plan";
import { commit } from "@carry/git/history";
import { open } from "@carry/git/repository";

import { fetchPatch, fetchPublished, fetchUpstream } from "./capture-fetch";
import { checkPatch } from "./capture-patch";
import { credentialOption, Credentials } from "./credentials";
import { lineage } from "./lineage";
import type { Capture, RefreshPayload } from "./run";

export { lineageProblem } from "./capture-patch";

export const captureInputs = (payload: RefreshPayload, plan: Plan) =>
  Effect.gen(function* () {
    const repository = yield* open(payload.repository);
    const fetching = {
      credentials: credentialOption(yield* Credentials),
      payload,
      repository,
    };
    const upstream = yield* fetchUpstream(fetching);
    const previous = yield* fetchPublished(fetching);
    const published =
      previous === undefined
        ? undefined
        : (yield* lineage(repository, previous)).boundary;
    const captured = yield* Effect.all(
      plan.order.map((patch) =>
        Effect.flatMap(fetchPatch(fetching, patch), (source) =>
          checkPatch({
            patch,
            plan,
            repository,
            source,
            upstream,
            ...(published === undefined ? {} : { published }),
          }),
        ),
      ),
    );
    const rewritten = captured.some((entry) => entry.rewritten);
    const result: Capture = {
      config: configDigest(payload.config),
      sources: captured.map((entry) => entry.source),
      upstream,
      upstreamTime: (yield* commit(repository, upstream)).committer.timestamp,
      ...(previous === undefined ? {} : { previous }),
      ...(rewritten ? { upstreamRewritten: true } : {}),
    };
    return result;
  });
