/*
 * The GitHub Actions entry point. It decodes the step's inputs and runs the
 * step; expected failures become one error annotation and exit status 1.
 */
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import { Console, Effect } from "effect";

import { describeError, isCarryError } from "@carry/engine/errors";

import { decodeInputs } from "./inputs";
import { failure } from "./report";
import { execute } from "./step";

const fail = (message: string) =>
  Console.log(failure(message)).pipe(
    Effect.andThen(
      Effect.sync(() => {
        process.exitCode = 1;
      }),
    ),
  );

const program = decodeInputs(process.env).pipe(
  Effect.matchEffect({
    onFailure: (reason) => fail(`invalid inputs: ${reason}`),
    onSuccess: (inputs) =>
      execute(inputs).pipe(
        Effect.catchIf(isCarryError, (error) => fail(describeError(error))),
      ),
  }),
  Effect.provide(BunServices.layer),
);

BunRuntime.runMain(program);
