/*
 * The `plan` and `prune` commands: read the configured plan and remove old
 * runs.
 */
import { Console, Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";

import { PositiveInt } from "@carry/domain/config";
import { loadConfig } from "@carry/engine/files";
import { prune } from "@carry/engine/program";

import { config, configFile, repository, state, stateOption } from "./options";

export const planCommand = Command.make(
  "plan",
  { config, repository },
  (options) =>
    Effect.gen(function* () {
      const loaded = yield* loadConfig(configFile(options));
      yield* Effect.forEach(
        loaded.plan.order,
        (patch) => {
          const requires = loaded.plan.closure.get(patch.id) ?? [];
          return Console.log(
            requires.length === 0
              ? patch.id
              : `${patch.id} (on ${requires.join(", ")})`,
          );
        },
        { discard: true },
      );
    }),
).pipe(Command.withDescription("Print the patches in application order."));

export const pruneCommand = Command.make(
  "prune",
  {
    config,
    keep: Flag.Int("keep").pipe(
      Flag.withAlias("k"),
      Flag.withSchema(PositiveInt),
      Flag.withDescription(
        "Runs to keep; defaults to the configured retention.",
      ),
      Flag.optional,
    ),
    repository,
    state,
  },
  (options) =>
    Effect.gen(function* () {
      const loaded = yield* loadConfig(configFile(options));
      const removed = yield* prune({
        keep: Option.getOrElse(
          options.keep,
          () => loaded.config.retention.runs,
        ),
        repository: options.repository,
        ...stateOption(options.state),
      });
      yield* Console.log(
        removed.length === 0
          ? "nothing to prune"
          : `pruned ${removed.join(", ")}`,
      );
    }),
).pipe(
  Command.withDescription(
    "Remove old runs' refs, worktrees, and files from the state directory.",
  ),
);
