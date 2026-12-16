import assert from "node:assert/strict";
import { test } from "node:test";

import { acceptsPath } from "#src/path";

await test("worktree mutations require a child path outside Git metadata", () => {
  for (const name of [
    "",
    ".",
    "child/..",
    "..",
    ".GiT/config",
    "dir/.git",
    "a/../b",
  ])
    assert.equal(acceptsPath(name.split("/"), "write"), false);
  assert.equal(acceptsPath(["."], "read"), true);
  assert.equal(acceptsPath(["src", "file"], "write"), true);
});
