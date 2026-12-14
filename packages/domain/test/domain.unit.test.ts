import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit, Result, Schema } from "effect";

import { configDigest, decodeConfig, Patch } from "@carry/domain/config";
import { PatchId } from "@carry/domain/identifiers";
import { plan, settlementBatches } from "@carry/domain/plan";
import { checkCoverage, StackManifest } from "@carry/domain/settlement";

const patch = Schema.decodeUnknownSync(Patch);
const id = Schema.decodeUnknownSync(PatchId);
const sha = (digit: string) => digit.repeat(40);

const problem = (input: readonly Patch[]) => {
  const planned = plan(input);
  return Result.isFailure(planned) ? planned.failure.problem : undefined;
};

const patches = [
  patch({ branch: "p/c", id: "c", requires: ["b"] }),
  patch({ branch: "p/a", id: "a" }),
  patch({ branch: "p/b", id: "b", requires: ["a"] }),
  patch({ branch: "p/d", id: "d" }),
];

await test("plans dependencies first and records transitive closures", () => {
  const planned = plan(patches);
  assert.ok(Result.isSuccess(planned));
  assert.deepEqual(
    planned.success.order.map((entry) => entry.id),
    ["a", "b", "c", "d"],
  );
  assert.deepEqual(planned.success.closure.get(id("c")), ["a", "b"]);
  assert.deepEqual(planned.success.closure.get(id("d")), []);
});

await test("rejects duplicate, missing, and cyclic dependencies", () => {
  assert.equal(
    problem([...patches, patch({ branch: "x", id: "a" })]),
    "duplicate",
  );
  assert.equal(
    problem([patch({ branch: "x", id: "x", requires: ["y"] })]),
    "missing-dependency",
  );
  assert.equal(
    problem([
      patch({ branch: "x", id: "x", requires: ["y"] }),
      patch({ branch: "y", id: "y", requires: ["x"] }),
    ]),
    "cycle",
  );
});

await test("configuration fills defaults and rejects unknown keys", () => {
  const base = {
    fork: { branch: "published", remote: "origin" },
    patches: [{ branch: "p/a", id: "a" }],
    upstream: { branch: "main", url: "https://example.com/u.git" },
    version: 1,
  };
  const decoded = Effect.runSync(decodeConfig(JSON.stringify(base)));
  assert.deepEqual(decoded.patches[0], {
    branch: "p/a",
    droppable: false,
    id: "a",
    requires: [],
    sensitive: false,
    verify: [],
  });
  const misspelled = Effect.runSyncExit(
    decodeConfig(JSON.stringify({ ...base, verfy: [] })),
  );
  assert.ok(Exit.isFailure(misspelled));
  const badBranch = Effect.runSyncExit(
    decodeConfig(
      JSON.stringify({ ...base, patches: [{ branch: "-x", id: "a" }] }),
    ),
  );
  assert.ok(Exit.isFailure(badBranch));

  const withRepair = Effect.runSync(
    decodeConfig(
      JSON.stringify({ ...base, repair: { model: "anthropic/claude-sonnet" } }),
    ),
  );
  assert.deepEqual(withRepair.repair?.model, {
    name: "claude-sonnet",
    provider: "anthropic",
  });
  const reordered = Effect.runSync(
    decodeConfig(
      JSON.stringify(
        Object.fromEntries([
          ["patches", [{ branch: "p/a", id: "a" }]],
          ["version", 1],
          ["upstream", { branch: "main", url: "https://example.com/u.git" }],
          ["fork", { branch: "published", remote: "origin" }],
        ]),
      ),
    ),
  );
  assert.equal(configDigest(decoded), configDigest(reordered));
});

await test("coverage rejects manifests that disagree with the plan", () => {
  const planned = plan(patches);
  assert.ok(Result.isSuccess(planned));
  const manifest = (
    settlements: readonly unknown[],
    stack: readonly unknown[],
  ) =>
    Schema.decodeUnknownSync(StackManifest)({
      candidate: sha("f"),
      config: "a".repeat(64),
      run: "r",
      settlements,
      stack,
      upstream: sha("0"),
      version: 1,
    });
  const accepted = (patchId: string, digit: string) => ({
    _tag: "Accepted",
    commit: sha(digit),
    patch: patchId,
    source: sha(digit),
  });
  const consistent = manifest(
    [
      accepted("a", "1"),
      { _tag: "Dropped", patch: "b", reason: "x" },
      { _tag: "Dropped", patch: "c", reason: "x" },
      accepted("d", "4"),
    ],
    [
      { commit: sha("5"), patch: "a" },
      { commit: sha("6"), patch: "d" },
    ],
  );
  assert.ok(Result.isSuccess(checkCoverage(planned.success, consistent)));
  for (const config of [sha("a"), "Z".repeat(64), "a".repeat(65)])
    assert.ok(!Schema.is(StackManifest)({ ...consistent, config }));
  const orphan = manifest(
    [
      accepted("a", "1"),
      { _tag: "Dropped", patch: "b", reason: "x" },
      accepted("c", "3"),
      accepted("d", "4"),
    ],
    [
      { commit: sha("5"), patch: "a" },
      { commit: sha("6"), patch: "c" },
      { commit: sha("7"), patch: "d" },
    ],
  );
  const failure = checkCoverage(planned.success, orphan);
  assert.ok(Result.isFailure(failure));
  assert.match(failure.failure, /c ships without its dropped b/u);
  const missing = manifest(
    [accepted("a", "1")],
    [{ commit: sha("5"), patch: "a" }],
  );
  assert.ok(Result.isFailure(checkCoverage(planned.success, missing)));
});

await test("settlement batches separate dependencies and preserve serial order by default", () => {
  const planned = plan(patches);
  assert.ok(Result.isSuccess(planned));
  const batches = (limit: number) =>
    settlementBatches(planned.success, limit).map((group) =>
      group.map((entry) => entry.id),
    );
  assert.deepEqual(batches(1), [["a"], ["b"], ["c"], ["d"]]);
  assert.deepEqual(batches(2), [["a", "d"], ["b"], ["c"]]);
});
