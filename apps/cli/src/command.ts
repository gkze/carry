/*
 * The `carry` command tree. Handlers only translate flags into the shared
 * program and render its results; every decision lives in the engine.
 */
import { Command } from "effect/cli";

import { patchCommand } from "./patch";
import { promoteCommand } from "./promote";
import { refreshCommand } from "./refresh";
import { planCommand, pruneCommand } from "./stack";

export const carry = Command.make("carry").pipe(
  Command.withDescription("Carry a fork's patch stack onto its upstream."),
  Command.withSubcommands([
    planCommand,
    refreshCommand,
    promoteCommand,
    pruneCommand,
    patchCommand,
  ]),
);
