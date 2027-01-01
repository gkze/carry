/*
 * The `patch` command group: write and maintain patch branches.
 */
import path from "node:path";

import { stdin } from "bun";
import { Console, Effect } from "effect";
import { Command, Flag } from "effect/cli";

import {
  acceptProposal,
  checkPatches,
  newPatch,
  savePatch,
} from "@carry/engine/authoring";
import { AuthoringError } from "@carry/engine/errors";
import { loadConfig, loadPromotionManifest } from "@carry/engine/files";
import { checkPush, commitTrailer } from "@carry/engine/hooks";

import {
  config,
  configFile,
  credentials,
  patchId,
  repository,
} from "./options";

const patchNewCommand = Command.make(
  "new",
  { config, patch: patchId, repository },
  (options) =>
    Effect.gen(function* () {
      const loaded = yield* loadConfig(configFile(options));
      const created = yield* newPatch({
        config: loaded.config,
        id: options.patch,
        repository: options.repository,
      }).pipe(Effect.provide(yield* credentials));
      yield* Console.log(`created ${created.branch} at ${created.base}`);
    }),
).pipe(
  Command.withDescription("Create a configured patch's branch on its base."),
);

const patchSaveCommand = Command.make(
  "save",
  { config, patch: patchId, repository },
  (options) =>
    Effect.gen(function* () {
      const loaded = yield* loadConfig(configFile(options));
      const saved = yield* savePatch({
        config: loaded.config,
        id: options.patch,
        repository: options.repository,
      });
      yield* Console.log(
        saved.changed
          ? `trailer added: ${saved.commit}`
          : `already carries its trailer: ${saved.commit}`,
      );
    }),
).pipe(
  Command.withDescription(
    "Give the tip of a patch's branch its Patch-Id trailer.",
  ),
);

const patchCheckCommand = Command.make(
  "check",
  { config, repository },
  (options) =>
    Effect.gen(function* () {
      const loaded = yield* loadConfig(configFile(options));
      const reports = yield* checkPatches({
        config: loaded.config,
        repository: options.repository,
      }).pipe(Effect.provide(yield* credentials));
      yield* Effect.forEach(
        reports,
        (report) => Console.log(`${report.patch}: ${report.problem ?? "ok"}`),
        { discard: true },
      );
      if (reports.some((report) => report.problem !== undefined))
        process.exitCode = 1;
    }),
).pipe(
  Command.withDescription(
    "Report what a refresh would refuse about each local patch branch.",
  ),
);

const patchAcceptCommand = Command.make(
  "accept",
  {
    config,
    manifest: Flag.String("manifest").pipe(
      Flag.withAlias("m"),
      Flag.withDescription("The manifest of the run that made the proposal."),
    ),
    patch: patchId,
    repository,
  },
  (options) =>
    Effect.gen(function* () {
      const loaded = yield* loadConfig(configFile(options));
      const manifest = yield* loadPromotionManifest(
        path.resolve(options.manifest),
      );
      const accepted = yield* acceptProposal({
        config: loaded.config,
        id: options.patch,
        manifest,
        repository: options.repository,
      }).pipe(Effect.provide(yield* credentials));
      yield* Console.log(
        `${accepted.branch} is now ${accepted.commit}${
          accepted.previous === undefined ? "" : ` (was ${accepted.previous})`
        }`,
      );
    }),
).pipe(
  Command.withDescription(
    "Move a patch's branch to the adapted revision a refresh proposed.",
  ),
);

export const patchCommand = Command.make("patch").pipe(
  Command.withDescription("Write and maintain patch branches."),
  Command.withSubcommands([
    patchNewCommand,
    patchSaveCommand,
    patchCheckCommand,
    Command.make("trailer", { config, repository }, (options) =>
      Effect.gen(function* () {
        const loaded = yield* loadConfig(configFile(options));
        yield* Console.log(
          yield* commitTrailer({
            config: loaded.config,
            repository: options.repository,
          }),
        );
      }),
    ).pipe(
      Command.withDescription("Print the current patch branch's Git trailer."),
    ),
    Command.make(
      "pre-push",
      {
        config,
        repository,
        upstreamRef: Flag.String("upstream-ref").pipe(
          Flag.withAlias("u"),
          Flag.withDefault("refs/carry/authoring/upstream"),
        ),
      },
      (options) =>
        Effect.gen(function* () {
          const loaded = yield* loadConfig(configFile(options));
          const updates = yield* Effect.tryPromise({
            catch: () =>
              new AuthoringError({ reason: "cannot read pre-push input" }),
            try: () => stdin.text(),
          });
          yield* checkPush({ ...options, config: loaded.config, updates });
        }),
    ).pipe(
      Command.withDescription(
        "Validate pushed patch refs offline from Git pre-push stdin.",
      ),
    ),
    patchAcceptCommand,
  ]),
);
