/*
 * Shared terminal runner for `carry-dev` with Bun platform services.
 */
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import { Console, Effect } from "effect";
import { Command } from "effect/cli";

import { describeDevError, isDevError } from "@carry/dev/errors";

import { devCommand } from "./command";

/** Run the `carry-dev` CLI reporting `version` for `--version`. */
export const runDevCli = (version: string) => {
  const program = Command.run(devCommand, { version }).pipe(
    Effect.catchIf(isDevError, (error) =>
      Console.error(`carry-dev: ${describeDevError(error)}`).pipe(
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
