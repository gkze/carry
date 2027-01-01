/*
 * The `refresh` command: carry every patch onto upstream, then report the
 * manifest through annotations, the step summary, and step outputs. On
 * failure the summary lists the settlements made before it.
 */

import { Console, Effect, Layer, Option } from "effect";

import { describeError, isCarryError } from "@carry/engine/errors";
import {
  loadManifest,
  loadReviewManifest,
  reviewsPath,
  runTransferPath,
  stateDirectory,
} from "@carry/engine/files";
import { journalOptions, refresh } from "@carry/engine/program";
import { readProgress } from "@carry/engine/report";
import { githubDiscussions } from "@carry/github/discussions";
import { repairAgent } from "@carry/models/agent";

import type { CommandInputs, StepContext } from "./context";
import {
  annotations,
  blockedReviewOutputs,
  failureSummary,
  refreshOutputs,
  renderOutputs,
  summary,
} from "./report";
import { append, delimiter } from "./step-files";

export const executeRefresh = ({
  credentials,
  inputs,
  loaded,
  state,
  verifier,
}: StepContext<CommandInputs<"refresh">>) =>
  Effect.gen(function* () {
    const run = inputs.CARRY_RUN;
    const result = yield* refresh({
      ...(yield* journalOptions),
      config: loaded.config,
      ...(inputs.CARRY_MANIFEST === undefined
        ? {}
        : { failed: yield* loadManifest(inputs.CARRY_MANIFEST) }),
      verifier,
      ...(loaded.config.repair === undefined
        ? {}
        : {
            agent: Layer.merge(
              repairAgent(loaded.config.repair),
              githubDiscussions(),
            ),
          }),
      credentials,
      repository: inputs.CARRY_REPOSITORY,
      run,
      ...state,
    }).pipe(
      Effect.tapError((error) =>
        Effect.gen(function* () {
          const directory = yield* stateDirectory(
            inputs.CARRY_REPOSITORY,
            inputs.CARRY_STATE,
          );
          const progress = yield* readProgress(directory, run);
          yield* append(
            inputs.GITHUB_STEP_SUMMARY,
            failureSummary(
              run,
              isCarryError(error) ? describeError(error) : String(error),
              Option.match(progress, {
                onNone: () => [],
                onSome: ({ settlements }) => settlements,
              }),
            ),
          );
          const reviewFile = reviewsPath(directory, run);
          const reviews = yield* loadReviewManifest(reviewFile).pipe(
            Effect.option,
          );
          if (Option.isSome(reviews))
            yield* append(
              inputs.GITHUB_OUTPUT,
              renderOutputs(
                blockedReviewOutputs(
                  reviews.value,
                  reviewFile,
                  runTransferPath(directory, reviews.value.run),
                ),
                delimiter,
              ),
            );
        }).pipe(Effect.ignore),
      ),
    );
    yield* Effect.forEach(annotations(result.manifest), Console.log, {
      discard: true,
    });
    yield* append(inputs.GITHUB_STEP_SUMMARY, summary(result.manifest));
    yield* append(
      inputs.GITHUB_OUTPUT,
      renderOutputs(
        refreshOutputs(result.manifest, result.file, result.transfer),
        delimiter,
      ),
    );
  });
