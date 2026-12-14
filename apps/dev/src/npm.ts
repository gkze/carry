/*
 * `@gkze/carry` npm packaging subcommands: build, verify, stage, and publish.
 */
import { Console, Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";

import { buildNpm, publishNpm, stageNpm, verifyNpm } from "@carry/dev/npm";

import { npmToken, requireRoot, rootFlag } from "./options";

const npmBuildCommand = Command.make("build", { root: rootFlag }, (options) =>
  Effect.gen(function* () {
    const root = yield* requireRoot(options.root);
    const manifest = yield* buildNpm(root);
    yield* Console.log(`built ${manifest.name}`);
  }),
).pipe(Command.withDescription("Build the @gkze/carry npm package."));

const npmVerifyCommand = Command.make(
  "verify",
  {
    expectedVersion: Flag.String("expected-version").pipe(
      Flag.withDescription("Assert the built CLI prints carry v<version>."),
      Flag.optional,
    ),
    root: rootFlag,
  },
  (options) =>
    Effect.gen(function* () {
      const root = yield* requireRoot(options.root);
      const expected = Option.getOrUndefined(options.expectedVersion);
      const manifest = yield* verifyNpm(
        root,
        expected === undefined ? undefined : { expectedVersion: expected },
      );
      yield* Console.log(`verified ${manifest.name}`);
    }),
).pipe(
  Command.withDescription(
    "Build @gkze/carry, dry-run pack, and smoke-test the built CLI.",
  ),
);

const npmStageCommand = Command.make(
  "stage",
  {
    root: rootFlag,
    version: Flag.String("version").pipe(
      Flag.withDescription("Semver version (X.Y.Z) to stamp and verify."),
    ),
  },
  (options) =>
    Effect.gen(function* () {
      const root = yield* requireRoot(options.root);
      const manifest = yield* stageNpm(root, options.version);
      yield* Console.log(`staged ${manifest.name}@${options.version}`);
    }),
).pipe(
  Command.withDescription(
    "Copy README/LICENSE, stamp package.json, build, and verify @gkze/carry.",
  ),
);

const npmPublishCommand = Command.make(
  "publish",
  {
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Run bun publish with --dry-run."),
    ),
    root: rootFlag,
    version: Flag.String("version").pipe(
      Flag.withDescription("Semver version (X.Y.Z) to stage and publish."),
    ),
  },
  (options) =>
    Effect.gen(function* () {
      const root = yield* requireRoot(options.root);
      const secret = yield* npmToken;
      yield* publishNpm(root, {
        dryRun: options.dryRun,
        ...Option.match(secret, {
          onNone: () => ({}),
          onSome: (token) => ({ token }),
        }),
        version: options.version,
      });
      const verb = options.dryRun ? "dry-run published" : "published";
      yield* Console.log(`${verb} @gkze/carry@${options.version}`);
    }),
).pipe(Command.withDescription("Stage, verify, and publish @gkze/carry."));

export const npmCommand = Command.make("npm").pipe(
  Command.withDescription("Build, verify, stage, and publish @gkze/carry."),
  Command.withSubcommands([
    npmBuildCommand,
    npmVerifyCommand,
    npmStageCommand,
    npmPublishCommand,
  ]),
);
