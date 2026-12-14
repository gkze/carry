/*
 * The `patch` command group: write and maintain patch branches.
 */
import path from "node:path";

import { Console, Effect } from "effect";
import { Command, Flag } from "effect/cli";

import {
  acceptProposal,
  checkPatches,
  newPatch,
  savePatch,
} from "@carry/engine/authoring";
import { loadConfig, loadManifest } from "@carry/engine/files";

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
      const manifest = yield* loadManifest(path.resolve(options.manifest));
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
    patchAcceptCommand,
  ]),
);
