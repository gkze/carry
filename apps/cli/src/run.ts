/*
 * Shared terminal runner: Bun's platform services and the `carry` command tree.
 * Expected failures are reported as one sentence; defects keep their cause.
 */
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import { Console, Effect } from "effect";
import { Command } from "effect/cli";

import { describeError, isCarryError } from "@carry/engine/errors";

import { carry } from "./command";

/** Run the `carry` CLI reporting `version` for `--version`. */
export const runCli = (version: string) => {
  const program = Command.run(carry, { version }).pipe(
    Effect.catchIf(isCarryError, (error) =>
      Console.error(`carry: ${describeError(error)}`).pipe(
        Effect.andThen(
          Effect.sync(() => {
            process.exitCode = 1;
          }),
        ),
      ),
    ),
    Effect.provide(BunServices.layer),
  );
  BunRuntime.runMain(program);
};
