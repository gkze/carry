import assert from "node:assert/strict";
import { test } from "node:test";

import { recentRuns } from "../src/recent-runs";

await test("history excludes the current run and keeps newest reports first", () => {
  assert.deepEqual(
    recentRuns(
      [
        { name: "a", time: 1 },
        { name: "now", time: 3 },
        { name: "b", time: 2 },
      ],
      "now",
    ),
    ["b", "a"],
  );
});
