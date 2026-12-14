/*
 * The `refresh` command: carry every patch onto upstream and print the
 * resulting manifest, or the settlements made before a failure.
 */

import { Console, Effect, Layer, Option } from "effect";
import { Command, Flag } from "effect/cli";

import { RunId } from "@carry/domain/identifiers";
import { loadConfig, stateDirectory } from "@carry/engine/files";
import { refresh } from "@carry/engine/program";
import { readProgress } from "@carry/engine/report";
import { githubDiscussions } from "@carry/github/discussions";
import { repairAgent } from "@carry/models/agent";

import {
  config,
  configFile,
  credentials,
  repository,
  state,
  stateOption,
} from "./options";
import { describeManifest, describeSettlement } from "./render";

export const refreshCommand = Command.make(
  "refresh",
  {
    config,
    repository,
    run: Flag.String("run").pipe(
      Flag.withAlias("r"),
      Flag.withSchema(RunId),
      Flag.withDescription("The run identity; reusing it resumes that run."),
    ),
    state,
  },
  (options) =>
    Effect.gen(function* () {
      const loaded = yield* loadConfig(configFile(options));
      const result = yield* refresh({
        config: loaded.config,
        ...(loaded.config.repair === undefined
          ? {}
          : {
              agent: Layer.merge(
                repairAgent(loaded.config.repair),
                githubDiscussions(),
              ),
            }),
        credentials: yield* credentials,
        repository: options.repository,
        run: options.run,
        ...stateOption(options.state),
      }).pipe(
        Effect.tapError(() =>
          Effect.gen(function* () {
            const directory = yield* stateDirectory(
              options.repository,
              Option.getOrUndefined(options.state),
            );
            const progress = yield* readProgress(directory, options.run);
            if (Option.isNone(progress)) return;
            yield* Console.error("settled before the failure:");
            yield* Effect.forEach(
              progress.value.settlements,
              (settlement) =>
                Console.error(`  ${describeSettlement(settlement)}`),
              { discard: true },
            );
          }).pipe(Effect.ignore),
        ),
      );
      yield* Console.log(describeManifest(result.manifest));
      yield* Console.log(`manifest: ${result.file}`);
      yield* Console.log(`transfer: ${result.transfer}`);
    }),
).pipe(Command.withDescription("Carry every patch onto upstream."));
