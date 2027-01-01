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
import { Effect, Ref, Result } from "effect";
import { Workflow } from "effect/workflow";

import { RefreshError } from "#src/errors";
import { settlePatch } from "#src/patch-flow";
import { writeBlockedReviews, writeProgress } from "#src/report";
import { RefreshPayload } from "#src/run";
import { configDigest } from "@carry/domain/config";
import { plan, settlementBatches } from "@carry/domain/plan";
import { StackManifest } from "@carry/domain/settlement";
import type { Settlement } from "@carry/domain/settlement";

import { finishStack, startStack } from "./recover";

/**
 * A run is keyed by its identity and configuration: executing it again with the
 * same configuration resumes it. The host refuses to reuse an identity under
 * another configuration, so one run directory never mixes two policies.
 */
export const refreshKey = ({
  config,
  run,
  failed,
}: Pick<RefreshPayload, "config" | "run" | "failed">) => {
  const key = `${run}:${configDigest(config)}`;
  return failed === undefined
    ? key
    : `${key}/${failed.candidate}/${failed.run}`;
};

export const Refresh = Workflow.make("CarryRefresh", {
  error: RefreshError,
  idempotencyKey: refreshKey,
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
    const capture = yield* startStack(payload, planned.success);
    const context = { capture, payload };
    const report = (settlements: readonly Settlement[]) =>
      writeProgress(payload.state, {
        run: payload.run,
        settlements,
        ...(capture.upstreamRewritten === true
          ? { upstreamRewritten: true }
          : {}),
      });
    const concurrency = payload.config.concurrency ?? 1;
    const ordered = (map: ReadonlyMap<Settlement["patch"], Settlement>) =>
      planned.success.order.flatMap(({ id }) => map.get(id) ?? []);
    const latest = yield* Ref.make<
      ReadonlyMap<Settlement["patch"], Settlement>
    >(new Map());
    const manifest = yield* Effect.gen(function* () {
      const settled = yield* Effect.reduce(
        settlementBatches(planned.success, concurrency),
        (): ReadonlyMap<Settlement["patch"], Settlement> => new Map(),
        (current, batch) =>
          Effect.gen(function* () {
            const results = yield* Effect.forEach(
              batch,
              (patch) =>
                settlePatch(context, {
                  dependencies: planned.success.closure.get(patch.id) ?? [],
                  patch,
                  settled: current,
                }),
              { concurrency },
            );
            const next = new Map<Settlement["patch"], Settlement>([
              ...current,
              ...results.map((result) => [result.patch, result] as const),
            ]);
            yield* Ref.set(latest, next);
            yield* report(ordered(next));
            return next;
          }),
      );
      return yield* finishStack(context, planned.success, ordered(settled));
    }).pipe(
      Effect.tapError((error) =>
        Ref.get(latest).pipe(
          Effect.flatMap((current) =>
            writeBlockedReviews({
              capture,
              error,
              payload,
              settlements: ordered(current),
            }),
          ),
        ),
      ),
    );
    yield* report(manifest.settlements);
    return manifest;
  }),
);
