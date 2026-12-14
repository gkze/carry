/*
 * Pure command specifications for Carry's local, hook, and CI verification
 * workflows. Adapters execute these specs without a shell.
 */

/** One direct process invocation with optional working directory and env. */
export interface CommandSpec {
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly label: string;
  readonly program: string;
}

/** Test tiers enforced by Carry's test ladder. */
export type TestTier = "all" | "e2e" | "integration" | "unit";

/** Check profiles: fast read-only push gate vs full local and CI suite. */
export type CheckProfile = "full" | "push";

const bunOfflineFlags = ["--no-install", "--no-env-file"] as const;
const testTimeoutMs = "30000";

/** Environment overrides isolating Git and Effect entity shutdown in tests. */
export const testEnvironment: Readonly<Record<string, string>> = {
  ENTITY_TERMINATION_TIMEOUT: "1 second",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

/** Build the `tsrs` type-check command specification. */
export const typecheckSpec = (options: {
  readonly cwd?: string;
  readonly hook: boolean;
}): CommandSpec => ({
  args: options.hook
    ? ["-p", "tsconfig.json", "--noEmit", "--incremental", "false"]
    : ["-p", "tsconfig.json"],
  ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
  label: options.hook ? "typecheck:hook" : "typecheck",
  program: "tsrs",
});

/** Build the Oxlint command specification (always under Bun, root config). */
export const lintSpec = (options: {
  readonly cwd?: string;
  readonly files?: readonly string[];
  readonly fix?: boolean;
}): CommandSpec => {
  const files = options.files ?? [];
  return {
    args: [
      "run",
      ...bunOfflineFlags,
      "--bun",
      "oxlint",
      "--disable-nested-config",
      ...(options.fix === true ? ["--fix"] : []),
      ...(files.length > 0 ? ["--", ...files] : []),
    ],
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    label: options.fix === true ? "lint:fix" : "lint",
    program: "bun",
  };
};

/** Build the Oxfmt command specification. */
export const formatSpec = (options: {
  readonly check: boolean;
  readonly cwd?: string;
  readonly files?: readonly string[];
}): CommandSpec => {
  const files = options.files ?? [];
  return {
    args: [
      "run",
      ...bunOfflineFlags,
      "--bun",
      "oxfmt",
      "--disable-nested-config",
      ...(options.check ? ["--check"] : []),
      ...(files.length > 0 ? ["--", ...files] : ["."]),
    ],
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    label: options.check ? "format:check" : "format",
    program: "bun",
  };
};

/** Build the `graphqlgen --check` command specification. */
export const graphqlCheckSpec = (cwd?: string): CommandSpec => ({
  args: [
    "run",
    "--cwd",
    "packages/github",
    "--no-install",
    "--bun",
    "graphqlgen",
    "--check",
  ],
  ...(cwd === undefined ? {} : { cwd }),
  label: "graphql:check",
  program: "bun",
});

/** Build the `hk validate --deny-warnings` command specification. */
export const hooksValidateSpec = (cwd?: string): CommandSpec => ({
  args: ["validate", "--deny-warnings"],
  ...(cwd === undefined ? {} : { cwd }),
  label: "hooks:validate",
  program: "hk",
});

/** Build the `hk install --mise` command specification. */
export const hooksInstallSpec = (cwd?: string): CommandSpec => ({
  args: ["install", "--mise"],
  ...(cwd === undefined ? {} : { cwd }),
  label: "hooks:install",
  program: "hk",
});

/** Build the `bun test` command specification for a test tier. */
export const testSpec = (options: {
  readonly cwd?: string;
  readonly filters?: readonly string[];
  readonly tier: TestTier;
}): CommandSpec => {
  const filters = options.filters ?? [];
  if (options.tier === "unit")
    return {
      args: ["test", ...bunOfflineFlags, ".unit.test.ts", ...filters],
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      label: "test:unit",
      program: "bun",
    };
  const tierFilter = options.tier === "all" ? [] : [`.${options.tier}.test.ts`];
  return {
    args: ["test", "--timeout", testTimeoutMs, ...tierFilter, ...filters],
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env: testEnvironment,
    label: options.tier === "all" ? "test" : `test:${options.tier}`,
    program: "bun",
  };
};

/** Ordered verification steps for `push` (fast, offline) or `full` (CI). */
export const checkPlanSpecs = (options: {
  readonly cwd?: string;
  readonly profile: CheckProfile;
}): readonly CommandSpec[] => {
  const pushSteps: readonly CommandSpec[] = [
    typecheckSpec({
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      hook: true,
    }),
    lintSpec(options.cwd === undefined ? {} : { cwd: options.cwd }),
    formatSpec({
      check: true,
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    }),
    testSpec({
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      tier: "unit",
    }),
  ];
  if (options.profile === "push") return pushSteps;
  return [
    graphqlCheckSpec(options.cwd),
    ...pushSteps,
    hooksValidateSpec(options.cwd),
    testSpec({
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      tier: "integration",
    }),
    testSpec({
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      tier: "e2e",
    }),
  ];
};
