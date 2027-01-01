/*
 * The `promote` command: publish a refreshed stack through the selected
 * transaction.
 */
import path from "node:path";

import { Console, Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";

import { loadConfig, loadPromotionManifest } from "@carry/engine/files";
import { publish } from "@carry/engine/program";
import { selectTransaction } from "@carry/github/select";

import {
  config,
  configFile,
  credentials,
  forge,
  repository,
  state,
  stateOption,
  token,
} from "./options";

export const promoteCommand = Command.make(
  "promote",
  {
    config,
    manifest: Flag.String("manifest").pipe(
      Flag.withAlias("m"),
      Flag.withDescription("The manifest a refresh wrote."),
    ),
    repository,
    requireAtomic: Flag.Boolean("require-atomic").pipe(
      Flag.withAlias("a"),
      Flag.withDefault(false),
      Flag.withDescription(
        "Fail instead of falling back to a non-atomic push.",
      ),
    ),
    state,
    transfer: Flag.String("transfer").pipe(
      Flag.withAlias("t"),
      Flag.withDescription(
        "The transfer repository a refresh in another checkout wrote.",
      ),
      Flag.optional,
    ),
  },
  (options) =>
    Effect.gen(function* () {
      const loaded = yield* loadConfig(configFile(options));
      const manifest = yield* loadPromotionManifest(
        path.resolve(options.manifest),
      );
      const secret = yield* token;
      const transaction = yield* selectTransaction({
        ...(yield* forge),
        remote: loaded.config.fork.remote,
        repository: options.repository,
        requireAtomic: options.requireAtomic,
        run: manifest.run,
        ...Option.match(secret, {
          onNone: () => ({}),
          onSome: (value) => ({ token: value }),
        }),
      });
      const promotion = yield* publish(
        {
          ...loaded,
          manifest,
          repository: options.repository,
          ...stateOption(options.state),
          ...Option.match(options.transfer, {
            onNone: () => ({}),
            onSome: (transfer) => ({ transfer: path.resolve(transfer) }),
          }),
        },
        transaction,
        yield* credentials,
      );
      const moved =
        promotion._tag === "Promoted"
          ? `${String(promotion.refs.length)} refs, ${promotion.guarantee}`
          : "";
      const label = promotion.candidate ?? "reviews";
      yield* Console.log(
        promotion._tag === "Promoted"
          ? `published ${label} (${moved})`
          : `already published ${label}`,
      );
    }),
).pipe(
  Command.withDescription(
    "Publish a refreshed stack; atomically on GitHub when CARRY_TOKEN is set.",
  ),
);
