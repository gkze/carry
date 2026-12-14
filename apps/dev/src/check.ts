/*
 * Check, typecheck, lint, format, hooks, and test CLI subcommands.
 */
import { Effect } from "effect";
import { Command, Flag } from "effect/cli";

import {
  runCheck,
  runFormat,
  runGraphqlCheck,
  runHooksInstall,
  runHooksValidate,
  runLint,
  runTests,
  runTypecheck,
} from "@carry/dev/check";

import { checkDirectory, filesArgument, rootFlag } from "./options";

export const checkCommand = Command.make(
  "check",
  {
    push: Flag.Boolean("push").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Run the fast read-only pre-push gate (typecheck, lint, format, unit).",
      ),
    ),
    root: rootFlag,
  },
  (options) =>
    Effect.gen(function* () {
      const cwd = yield* checkDirectory(options.root);
      yield* runCheck({ cwd, profile: options.push ? "push" : "full" });
    }),
).pipe(
  Command.withDescription(
    "Run typecheck, lint, format, hook validation, tests, and npm verify.",
  ),
);

export const typecheckCommand = Command.make(
  "typecheck",
  {
    hook: Flag.Boolean("hook").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Run read-only with --noEmit --incremental false."),
    ),
    root: rootFlag,
  },
  (options) =>
    Effect.gen(function* () {
      const cwd = yield* checkDirectory(options.root);
      yield* runTypecheck({ cwd, hook: options.hook });
    }),
).pipe(Command.withDescription("Run tsrs typecheck."));

export const lintCommand = Command.make(
  "lint",
  {
    files: filesArgument,
    fix: Flag.Boolean("fix").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Apply automatic lint fixes."),
    ),
    root: rootFlag,
  },
  (options) =>
    Effect.gen(function* () {
      const cwd = yield* checkDirectory(options.root);
      yield* runLint({ cwd, files: options.files, fix: options.fix });
    }),
).pipe(Command.withDescription("Run Oxlint with the root policy."));

export const formatCommand = Command.make(
  "format",
  {
    check: Flag.Boolean("check").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Verify formatting without modifying files."),
    ),
    files: filesArgument,
    root: rootFlag,
  },
  (options) =>
    Effect.gen(function* () {
      const cwd = yield* checkDirectory(options.root);
      yield* runFormat({ check: options.check, cwd, files: options.files });
    }),
).pipe(Command.withDescription("Format or check files with Oxfmt."));

const hooksValidateCommand = Command.make(
  "validate",
  { root: rootFlag },
  (options) =>
    Effect.gen(function* () {
      const cwd = yield* checkDirectory(options.root);
      yield* runHooksValidate(cwd);
    }),
).pipe(Command.withDescription("Validate hk.pkl with warnings denied."));

const hooksInstallCommand = Command.make(
  "install",
  { root: rootFlag },
  (options) =>
    Effect.gen(function* () {
      const cwd = yield* checkDirectory(options.root);
      yield* runHooksInstall(cwd);
    }),
).pipe(Command.withDescription("Install Git hooks via hk."));

export const graphqlCommand = Command.make(
  "graphql",
  { root: rootFlag },
  (options) =>
    Effect.gen(function* () {
      const cwd = yield* checkDirectory(options.root);
      yield* runGraphqlCheck(cwd);
    }),
).pipe(
  Command.withDescription(
    "Verify generated GitHub GraphQL operations are up to date.",
  ),
);

export const hooksCommand = Command.make("hooks").pipe(
  Command.withDescription("Validate or install Git hooks."),
  Command.withSubcommands([hooksValidateCommand, hooksInstallCommand]),
);

const testTierCommand = (
  name: "all" | "e2e" | "integration" | "unit",
  description: string,
) =>
  Command.make(name, { filters: filesArgument, root: rootFlag }, (options) =>
    Effect.gen(function* () {
      const cwd = yield* checkDirectory(options.root);
      yield* runTests({ cwd, filters: options.filters, tier: name });
    }),
  ).pipe(Command.withDescription(description));

export const testCommand = Command.make("test").pipe(
  Command.withDescription("Run Carry's test tiers."),
  Command.withSubcommands([
    testTierCommand("unit", "Run deterministic unit tests."),
    testTierCommand("integration", "Run integration tests."),
    testTierCommand("e2e", "Run end-to-end tests."),
    testTierCommand("all", "Run every test tier."),
  ]),
);
