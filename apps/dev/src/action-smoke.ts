/*
 * Composite GitHub Action smoke-test setup and verification subcommands.
 */
import { Console, Effect } from "effect";
import { Command, Flag } from "effect/cli";

import { setupActionSmoke, verifyActionSmoke } from "@carry/dev/action-smoke";

const dirFlag = Flag.String("dir").pipe(
  Flag.withDescription("Directory holding the disposable smoke-test fixture."),
);

const setupCommand = Command.make("setup", { dir: dirFlag }, (options) =>
  Effect.gen(function* () {
    const fixture = yield* setupActionSmoke(options.dir);
    yield* Console.log(`prepared action smoke fixture at ${fixture.root}`);
  }),
).pipe(
  Command.withDescription(
    "Prepare bare upstream/fork repos and checkout for action smoke test.",
  ),
);

const verifyCommand = Command.make(
  "verify",
  {
    candidate: Flag.String("candidate").pipe(
      Flag.withDescription("Candidate SHA output from refresh."),
    ),
    dir: dirFlag,
    guarantee: Flag.String("guarantee").pipe(
      Flag.withDescription("Guarantee output from promote."),
    ),
    promotion: Flag.String("promotion").pipe(
      Flag.withDescription("Promotion output from promote."),
    ),
  },
  (options) =>
    Effect.gen(function* () {
      const published = yield* verifyActionSmoke({
        candidate: options.candidate,
        directory: options.dir,
        guarantee: options.guarantee,
        promotion: options.promotion,
      });
      yield* Console.log(`verified published stack at ${published}`);
    }),
).pipe(
  Command.withDescription(
    "Verify the composite Action promoted the expected candidate stack.",
  ),
);

export const actionSmokeCommand = Command.make("action-smoke").pipe(
  Command.withDescription(
    "Prepare and verify the composite Action smoke test.",
  ),
  Command.withSubcommands([setupCommand, verifyCommand]),
);
