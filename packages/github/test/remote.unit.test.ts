import assert from "node:assert/strict";
import { test } from "node:test";

import { parseRemote } from "@carry/github/remote";

await test("parses GitHub remotes on the configured host only", () => {
  for (const url of [
    "https://github.com/gkze/carry.git",
    "git@github.com:gkze/carry.git",
    "git@GitHub.com:gkze/carry.git",
  ])
    assert.deepEqual(parseRemote(url, "github.com"), {
      name: "carry",
      owner: "gkze",
    });
  assert.equal(
    parseRemote("https://example.com/gkze/carry", "github.com"),
    undefined,
  );
  assert.equal(parseRemote("/tmp/fork.git", "github.com"), undefined);
});
