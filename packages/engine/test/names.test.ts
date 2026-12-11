/*
 * Names derived from run and patch identities, and the path patterns that
 * rules match, stay distinct.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { matchesPath } from "../src/replay";
import { worktreeName } from "../src/run";

await test("worktree names and rule paths do not collide", () => {
  assert.notEqual(
    worktreeName("r", "patch-a-stack"),
    worktreeName("r-patch-a", "stack"),
  );
  assert.ok(matchesPath("bun.lock", "bun.lock"));
  assert.ok(matchesPath("packages/*/bun.lock", "packages/a/bun.lock"));
  assert.ok(!matchesPath("packages/*/bun.lock", "packages/a/b/bun.lock"));
  assert.ok(!matchesPath("bun.lock", "bun_lock"));
});
