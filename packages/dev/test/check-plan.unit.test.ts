import assert from "node:assert/strict";
import { test } from "node:test";

import {
  checkPlanSpecs,
  formatSpec,
  hooksValidateSpec,
  lintSpec,
  testEnvironment,
  testSpec,
  typecheckSpec,
} from "@carry/dev/check-plan";

await test("push check plan stays offline and stops at unit tests", () => {
  const steps = checkPlanSpecs({ cwd: "/repo", profile: "push" });
  assert.deepEqual(
    steps.map(({ label }) => label),
    ["typecheck:hook", "lint", "format:check", "test:unit"],
  );
  for (const step of steps) assert.equal(step.cwd, "/repo");
});

await test("full check plan adds graphql, hook validation, and higher test tiers", () => {
  const steps = checkPlanSpecs({ profile: "full" });
  assert.deepEqual(
    steps.map(({ label }) => label),
    [
      "graphql:check",
      "typecheck:hook",
      "lint",
      "format:check",
      "test:unit",
      "hooks:validate",
      "test:integration",
      "test:e2e",
    ],
  );
});

await test("typecheck hook mode disables incremental emit", () => {
  const hook = typecheckSpec({ hook: true });
  const standard = typecheckSpec({ hook: false });
  assert.equal(hook.program, "tsrs");
  assert.ok(hook.args.includes("--noEmit"));
  assert.ok(hook.args.includes("--incremental"));
  assert.ok(hook.args.includes("false"));
  assert.deepEqual(standard.args, ["-p", "tsconfig.json"]);
});

await test("lint and format pass explicit file lists after --", () => {
  const lint = lintSpec({ files: ["a.ts", "b.ts"], fix: true });
  assert.deepEqual(lint.args.slice(-4), ["--fix", "--", "a.ts", "b.ts"]);
  const fmt = formatSpec({ check: true, files: ["a.ts"] });
  assert.deepEqual(fmt.args.slice(-3), ["--check", "--", "a.ts"]);
  const fmtAll = formatSpec({ check: false });
  assert.equal(fmtAll.args.at(-1), ".");
});

await test("test tiers isolate Git and Effect env above the unit tier", () => {
  const unit = testSpec({ tier: "unit" });
  assert.equal(unit.env, undefined);
  assert.ok(unit.args.includes("--no-install"));
  assert.ok(unit.args.includes(".unit.test.ts"));

  const integration = testSpec({ tier: "integration" });
  assert.deepEqual(integration.env, testEnvironment);
  assert.ok(integration.args.includes(".integration.test.ts"));

  const e2e = testSpec({ filters: ["refresh"], tier: "e2e" });
  assert.deepEqual(e2e.env, testEnvironment);
  assert.deepEqual(e2e.args.slice(-2), [".e2e.test.ts", "refresh"]);

  const hooks = hooksValidateSpec("/repo");
  assert.deepEqual(hooks, {
    args: ["validate", "--deny-warnings"],
    cwd: "/repo",
    label: "hooks:validate",
    program: "hk",
  });
});
