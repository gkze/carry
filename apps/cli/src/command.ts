import { Console, Effect, Option } from "effect";
/*
 * The `carry` command tree. Handlers only translate flags into the shared
 * program and render its results; every decision lives in the engine.
 */
import { Command } from "effect/cli";

import { loadConfig } from "@carry/engine/files";
import { listWorkflows } from "@carry/github/workflow-api";

import { config, configFile, repository, token } from "./options";
import { patchCommand } from "./patch";
import { promoteCommand } from "./promote";
import { refreshCommand } from "./refresh";
import { planCommand, pruneCommand } from "./stack";

const workflows = Command.make("workflows").pipe(
  Command.withSubcommands([
    Command.make("list", { config, repository }, (options) =>
      Effect.gen(function* () {
        const loaded = yield* loadConfig(configFile(options));
        const names = yield* listWorkflows(
          loaded.config.upstream,
          loaded.config.upstream.authenticate
            ? Option.getOrUndefined(yield* token)
            : undefined,
        );
        yield* Effect.forEach(names, (name) => Console.log(name), {
          discard: true,
        });
      }),
    ).pipe(
      Command.withDescription(
        "List workflow files on the configured upstream branch.",
      ),
    ),
  ]),
);

export const carry = Command.make("carry").pipe(
  Command.withDescription("Carry a fork's patch stack onto its upstream."),
  Command.withSubcommands([
    planCommand,
    refreshCommand,
    promoteCommand,
    pruneCommand,
    patchCommand,
    workflows,
  ]),
);
