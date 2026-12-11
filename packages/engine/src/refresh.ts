/*
 * The refresh workflow: carry every patch onto the current upstream and
 * assemble the stack to publish. Every step is a journaled activity: capture,
 * each patch's settlement, each repair turn, each conclusion, and assembly. A
 * resumed run replays them from the journal, so no settled patch and no
 * completed model turn runs twice. Each step starts by resetting its worktree
 * from recorded object names, never from what an interrupted step left.
 *
 * Environment failures (a fetch that cannot reach the network, a check program
 * that is missing, a model provider that stays down) are outages, not
 * outcomes: the host stops the run before the step completes, so repeating the
 * same run after fixing them retries that step. See `outage.ts`.
 */
import { Effect, Result } from "effect";
import { Workflow } from "effect/workflow";

import { configDigest } from "@carry/domain/config";
import { plan } from "@carry/domain/plan";
import { StackManifest } from "@carry/domain/settlement";
import type { Settlement } from "@carry/domain/settlement";

import { RefreshError } from "./errors";
import { settlePatch } from "./patch-flow";
import { assembleActivity, captureActivity } from "./refresh-activities";
import { writeProgress } from "./report";
import { RefreshPayload } from "./run";

/**
 * A run is keyed by its identity and configuration: executing it again with the
 * same configuration resumes it. The host refuses to reuse an identity under
 * another configuration, so one run directory never mixes two policies.
 */
export const Refresh = Workflow.make("CarryRefresh", {
  error: RefreshError,
  idempotencyKey: ({ config, run }) => `${run}:${configDigest(config)}`,
  payload: RefreshPayload,
  success: StackManifest,
});

/**
 * The workflow's implementation. It needs processes, and repairs failing
 * patches when a language model is provided.
 */
export const RefreshLive = Refresh.toLayer((payload) =>
  Effect.gen(function* () {
    const planned = plan(payload.config.patches);
    if (Result.isFailure(planned)) return yield* planned.failure;
    const capture = yield* captureActivity(payload, planned.success);
    const context = { capture, payload };
    const settled = new Map<Settlement["patch"], Settlement>();
    const report = (settlements: readonly Settlement[]) =>
      writeProgress(payload.state, {
        run: payload.run,
        settlements,
        ...(capture.upstreamRewritten === true
          ? { upstreamRewritten: true }
          : {}),
      });
    for (const patch of planned.success.order) {
      settled.set(
        patch.id,
        yield* settlePatch(context, {
          dependencies: planned.success.closure.get(patch.id) ?? [],
          patch,
          settled,
        }),
      );
      yield* report([...settled.values()]);
    }
    const manifest = yield* assembleActivity(context, planned.success, [
      ...settled.values(),
    ]);
    yield* report(manifest.settlements);
    return manifest;
  }),
);
