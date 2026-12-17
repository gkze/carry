import assert from "node:assert/strict";
import { test } from "node:test";

import { checkReport, deltaRejection } from "#src/repair/verification";

await test("an empty repair cannot be adopted", () => {
  assert.match(deltaRejection([]) ?? "", /no changes/u);
  assert.equal(deltaRejection(["a.txt"]), undefined);
});

await test("local results never certify pending workflows", () => {
  const workflows = ["ci.yml"];
  const success = { _tag: "Passed" } as const;
  assert.deepEqual(checkReport({ checks: [], workflows }, success), {
    local: "not-configured",
    output: "",
    pendingWorkflows: workflows,
  });
  assert.deepEqual(checkReport({ checks: [["test"]], workflows }, success), {
    local: "passed",
    output: "",
    pendingWorkflows: workflows,
  });
});
