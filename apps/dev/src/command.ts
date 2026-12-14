/*
 * The `carry-dev` command tree: thin CLI compositor over `@carry/dev` Effect
 * workflows.
 */
import { Command } from "effect/cli";

import { actionSmokeCommand } from "./action-smoke";
import {
  checkCommand,
  formatCommand,
  graphqlCommand,
  hooksCommand,
  lintCommand,
  testCommand,
  typecheckCommand,
} from "./check";
import { npmCommand } from "./npm";
import { releaseCommand } from "./release";

export const devCommand = Command.make("carry-dev").pipe(
  Command.withDescription(
    "Run Carry's development, packaging, smoke-test, and release workflows.",
  ),
  Command.withSubcommands([
    checkCommand,
    typecheckCommand,
    lintCommand,
    formatCommand,
    graphqlCommand,
    hooksCommand,
    testCommand,
    npmCommand,
    releaseCommand,
    actionSmokeCommand,
  ]),
);
