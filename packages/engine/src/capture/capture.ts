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

import { credentialOption, Credentials } from "#src/credentials";
import { lineage } from "#src/lineage";
import type { Capture, RefreshPayload } from "#src/run";
import { configDigest } from "@carry/domain/config";
import type { Plan } from "@carry/domain/plan";
import { commit } from "@carry/git/history";
import { open } from "@carry/git/repository";

import { fetchForkRefs, fetchUpstream } from "./fetch";
import { checkPatch } from "./patch";

export { lineageProblem } from "./patch";

export const captureInputs = (payload: RefreshPayload, plan: Plan) =>
  Effect.gen(function* () {
    const repository = yield* open(payload.repository);
    const fetching = {
      credentials: credentialOption(yield* Credentials),
      payload,
      repository,
    };
    // Upstream and fork fetches share one repository handle and .git/config.
    const upstream = yield* fetchUpstream(fetching);
    const { patches, previous } = yield* fetchForkRefs(fetching, plan.order);
    const published =
      previous === undefined
        ? undefined
        : (yield* lineage(repository, previous)).boundary;
    const captured = yield* Effect.all(
      plan.order.map((patch) =>
        checkPatch({
          patch,
          plan,
          repository,
          source: patches.get(patch.id),
          upstream,
          ...(published === undefined ? {} : { published }),
        }),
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
