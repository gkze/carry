import assert from "node:assert/strict";
import { test } from "node:test";

import { Result, Schema } from "effect";

import { Patch } from "@carry/domain/config";
import { PatchId } from "@carry/domain/identifiers";
import { plan } from "@carry/domain/plan";
import { Settlement } from "@carry/domain/settlement";

import { droppableShipped, dropWithDependents } from "../src/drop-policy";

const id = Schema.decodeUnknownSync(PatchId);
const patch = Schema.decodeUnknownSync(Patch);
const policy = (droppable: boolean) => {
  const entries = [
    patch({ branch: "p/a", droppable: true, id: "a" }),
    patch({ branch: "p/b", droppable: true, id: "b", requires: ["a"] }),
    patch({ branch: "p/c", droppable, id: "c", requires: ["b"] }),
    patch({ branch: "p/d", droppable: true, id: "d" }),
  ];
  const result = plan(entries);
  assert.ok(Result.isSuccess(result));
  return {
    patches: new Map(entries.map((entry) => [entry.id, entry])),
    plan: result.success,
  };
};
const commit = "a".repeat(40);
const proposal = "b".repeat(40);
const shipped = Schema.decodeUnknownSync(Schema.Array(Settlement))([
  { _tag: "Accepted", commit, patch: "a", source: commit },
  {
    _tag: "Held",
    commit,
    patch: "b",
    proposal,
    reason: "review",
    source: commit,
  },
  { _tag: "Accepted", commit, patch: "c", source: commit },
  { _tag: "Accepted", commit, patch: "d", source: commit },
]);
const drop = { reason: "failed", victim: id("a") };

await test("dropping a patch preserves proposals and removes transitive dependents", () => {
  assert.deepEqual(dropWithDependents(policy(true), shipped, drop), [
    { _tag: "Dropped", patch: "a", reason: "failed" },
    {
      _tag: "Dropped",
      patch: "b",
      proposal,
      reason: "requires a, which is dropped",
    },
    { _tag: "Dropped", patch: "c", reason: "requires a, which is dropped" },
    shipped[3],
  ]);
});

await test("a required dependent vetoes the entire drop", () => {
  assert.equal(dropWithDependents(policy(false), shipped, drop), undefined);
});

await test("assembly tries the latest droppable shipped patch first", () => {
  assert.deepEqual(
    droppableShipped(policy(false), shipped).map((entry) => entry.patch),
    ["d", "b", "a"],
  );
});
