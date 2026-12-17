import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";

import { workflowOutcome } from "#src/workflow-policy";
import { WorkflowSelection } from "@carry/domain/workflows";

await test("workflow selection is explicit and limited to workflow file names", () => {
  const decode = Schema.decodeUnknownSync(WorkflowSelection);
  assert.deepEqual(decode({ verify: ["ci.yml", "rust.yaml"] }).verify, [
    "ci.yml",
    "rust.yaml",
  ]);
  for (const file of ["../ci.yml", "deploy.yml?ref=main", "*", "ci.sh", ""])
    assert.throws(() => decode({ verify: [file] }));
});
await test("only successful checks of the requested revision pass", () => {
  const expected = { branch: "candidate", commit: "abc", file: "ci.yml" };
  const run = {
    conclusion: "success",
    event: "workflow_dispatch",
    head_branch: "candidate",
    head_sha: "abc",
    path: ".github/workflows/ci.yml",
    status: "completed",
  };
  assert.equal(workflowOutcome(expected, run), "pass");
  for (const change of [
    { head_sha: "bad" },
    { head_branch: "other" },
    { path: "other" },
    { event: "push" },
  ])
    assert.equal(workflowOutcome(expected, { ...run, ...change }), "stop");
  for (const conclusion of ["cancelled", "timed_out", "skipped"])
    assert.equal(workflowOutcome(expected, { ...run, conclusion }), "terminal");
  assert.equal(
    workflowOutcome(expected, { ...run, conclusion: null, status: "queued" }),
    "wait",
  );
  assert.equal(
    workflowOutcome(expected, { ...run, conclusion: "failure" }),
    "fail",
  );
});
