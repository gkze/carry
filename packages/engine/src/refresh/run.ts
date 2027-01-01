/*
 * One refresh run inside the state lock: execute the durable workflow against
 * its journal, stop it when a step reports an outage, and write the manifest
 * and transfer bundle it produced.
 */
import { Deferred, Effect, Layer, Option } from "effect";

import { anonymous } from "#src/credentials";
import type { Credentials } from "#src/credentials";
import { asGitFailure, RunInterrupted } from "#src/errors";
import {
  loadReviewManifest,
  manifestPath,
  reviewsPath,
  writeManifest,
} from "#src/files";
import { Outage } from "#src/outage";
import type { RepairAgent } from "#src/repair/agent";
import type { RemoteJournal } from "#src/runtime";
import { workflowRuntime } from "#src/runtime";
import { transferPath, writeTransfer } from "#src/transfer";
import { WorkflowChecks } from "#src/workflows";
import type { WorkflowVerifier } from "#src/workflows";

import { Refresh, RefreshLive, refreshKey } from "./refresh";

export interface RefreshOptions<E = never> extends Pick<
  Parameters<typeof Refresh.execute>[0],
  "config" | "run" | "failed"
> {
  /** Defaults to none: public remotes and local paths only. */
  readonly credentials?: Layer.Layer<Credentials>;
  readonly journal?: RemoteJournal;
  readonly verifier?: WorkflowVerifier;
  /**
   * The agent that repairs failing patches when the configuration enables
   * repair. Without it, failing patches are held or dropped.
   */
  readonly agent?: Layer.Layer<RepairAgent, E>;
  readonly repository: string;
  /** Defaults to the repository's state directory. */
  readonly state?: string;
}

/** Execute the run and write its manifest and transfer bundle. */
export const runRefresh = <E>(
  options: RefreshOptions<E>,
  repository: string,
  { journal, state }: { readonly journal: string; readonly state: string },
) =>
  Effect.gen(function* () {
    const report = yield* Deferred.make<string>();
    const workflow = RefreshLive.pipe(
      Layer.provideMerge(
        workflowRuntime(
          journal,
          options.journal === undefined
            ? undefined
            : { ...options.journal, owner: refreshKey(options) },
        ),
      ),
      Layer.provide(options.agent ?? Layer.empty),
      Layer.provide(options.credentials ?? anonymous),
      Layer.provide(
        options.verifier === undefined
          ? Layer.empty
          : Layer.succeed(WorkflowChecks, options.verifier),
      ),
      Layer.provide(Layer.succeed(Outage, Outage.of({ report }))),
    );
    /*
     * An outage stops the run: the race interrupts the workflow, and closing
     * its engine leaves the reporting step unjournaled. See `outage.ts`.
     */
    const manifest = yield* Effect.raceFirst(
      Refresh.execute({
        config: options.config,
        ...(options.failed === undefined ? {} : { failed: options.failed }),
        repository,
        run: options.run,
        state,
      }).pipe(Effect.provide(workflow)),
      Deferred.await(report).pipe(
        Effect.flatMap((reason) => Effect.fail(new RunInterrupted({ reason }))),
      ),
    ).pipe(
      Effect.tapError(() =>
        loadReviewManifest(reviewsPath(state, options.run)).pipe(
          Effect.option,
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.void,
              onSome: (reviews) =>
                writeTransfer(
                  repository,
                  transferPath(state, reviews),
                  reviews,
                ).pipe(Effect.ignore),
            }),
          ),
        ),
      ),
    );
    const file = manifestPath(state, options.run);
    yield* writeManifest(file, manifest);
    const transfer = yield* asGitFailure(
      writeTransfer(repository, transferPath(state, manifest), manifest),
    );
    return { file, manifest, transfer };
  });
