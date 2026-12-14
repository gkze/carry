/*
 * Orchestrate Carry's typecheck, lint, format, hook, test, and package
 * verification steps without a shell.
 */
import { Effect } from "effect";

import {
  checkPlanSpecs,
  formatSpec,
  graphqlCheckSpec,
  hooksInstallSpec,
  hooksValidateSpec,
  lintSpec,
  testSpec,
  typecheckSpec,
} from "./check-plan";
import type { CheckProfile, TestTier } from "./check-plan";
import { verifyNpm } from "./npm";
import { runStep } from "./process";

/** Run `tsrs` typechecking. */
export const runTypecheck = (options: {
  readonly cwd?: string;
  readonly hook: boolean;
}) => runStep(typecheckSpec(options));

/** Run Oxlint under Bun with `--disable-nested-config`. */
export const runLint = (options: {
  readonly cwd?: string;
  readonly files?: readonly string[];
  readonly fix?: boolean;
}) => runStep(lintSpec(options));

/** Run Oxfmt in check or write mode. */
export const runFormat = (options: {
  readonly check: boolean;
  readonly cwd?: string;
  readonly files?: readonly string[];
}) => runStep(formatSpec(options));

/** Verify generated GitHub GraphQL operations are up to date. */
export const runGraphqlCheck = (cwd?: string) => runStep(graphqlCheckSpec(cwd));

/** Validate `hk.pkl` with warnings denied. */
export const runHooksValidate = (cwd?: string) =>
  runStep(hooksValidateSpec(cwd));

/** Install Git hooks via `hk install --mise`. */
export const runHooksInstall = (cwd?: string) => runStep(hooksInstallSpec(cwd));

/** Run one or all tiers of the test suite. */
export const runTests = (options: {
  readonly cwd?: string;
  readonly filters?: readonly string[];
  readonly tier: TestTier;
}) => runStep(testSpec(options));

/**
 * Run either the fast read-only `push` gate or the full local and CI check
 * suite (including hook validation, all test tiers, and npm package
 * verification).
 */
export const runCheck = (options: {
  readonly cwd: string;
  readonly profile: CheckProfile;
}) =>
  Effect.gen(function* () {
    const steps = checkPlanSpecs({
      cwd: options.cwd,
      profile: options.profile,
    });
    // Steps stream directly to inherited stdio and fail fast in order.
    yield* Effect.forEach(steps, runStep, { concurrency: 1, discard: true });
    if (options.profile === "full")
      yield* verifyNpm(options.cwd, { skipGraphql: true });
  });
