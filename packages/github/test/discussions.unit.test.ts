import assert from "node:assert/strict";
import { test } from "node:test";

import { linkedIssues } from "../src/linked-issues";

await test("limit discussion lookups to unique local references", () => {
  assert.deepEqual(
    linkedIssues([
      "feat (#123)",
      "fixes #2 and #123",
      "see owner/project#4",
      "a #3 #4 #5",
    ]),
    ["123", "2", "3"],
  );
});
