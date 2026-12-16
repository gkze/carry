import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit } from "effect";

import {
  normalizeApiUrl,
  parseReleaseTag,
  parseRepositorySlug,
} from "@carry/dev/release-policy";

await test("parseReleaseTag extracts version and floating major tag", () => {
  assert.deepEqual(Effect.runSync(parseReleaseTag("v1.2.3")), {
    major: "v1",
    tag: "v1.2.3",
    version: "1.2.3",
  });
  assert.deepEqual(Effect.runSync(parseReleaseTag("v0.10.0")), {
    major: "v0",
    tag: "v0.10.0",
    version: "0.10.0",
  });
});

await test("parseReleaseTag rejects malformed or non-semver tags", () => {
  for (const bad of ["1.2.3", "v1.2", "v01.2.3", "v1.2.3-rc.1", ""]) {
    const exit = Effect.runSyncExit(parseReleaseTag(bad));
    assert.ok(Exit.isFailure(exit), `expected failure for "${bad}"`);
  }
});

await test("parseRepositorySlug splits owner/name and rejects invalid slugs", () => {
  assert.deepEqual(Effect.runSync(parseRepositorySlug("gkze/carry")), {
    name: "carry",
    owner: "gkze",
  });
  for (const bad of ["gkze", "gkze/carry/extra", "/carry", ""]) {
    const exit = Effect.runSyncExit(parseRepositorySlug(bad));
    assert.ok(Exit.isFailure(exit), `expected failure for "${bad}"`);
  }
});

await test("normalizeApiUrl removes trailing slashes", () => {
  assert.equal(
    normalizeApiUrl("https://api.github.com///"),
    "https://api.github.com",
  );
});
