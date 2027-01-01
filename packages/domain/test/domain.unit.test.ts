import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit, Result, Schema } from "effect";

import {
  configDigest,
  decodeConfig,
  Patch,
  StripPath,
} from "@carry/domain/config";
import type { CarryConfigInput } from "@carry/domain/config";
import { BranchName, PatchId, RunId } from "@carry/domain/identifiers";
import { plan, settlementBatches } from "@carry/domain/plan";
import {
  checkCoverage,
  checkReviewCoverage,
  isReviewManifest,
  PromotionManifest,
  StackManifest,
} from "@carry/domain/settlement";
import type { ReviewManifest } from "@carry/domain/settlement";

const patch = Schema.decodeSync(Patch);
const id = Schema.decodeSync(PatchId);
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
  } satisfies CarryConfigInput;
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
      JSON.stringify({
        ...base,
        repair: { model: "anthropic/claude-sonnet" },
      } satisfies CarryConfigInput),
    ),
  );
  assert.deepEqual(withRepair.repair?.model, {
    name: "claude-sonnet",
    provider: "anthropic",
  });
  const reordered = Effect.runSync(
    decodeConfig(
      JSON.stringify(Object.fromEntries(Object.entries(base).toReversed())),
    ),
  );
  assert.equal(configDigest(decoded), configDigest(reordered));
});

await test("coverage rejects manifests that disagree with the plan", () => {
  const planned = plan(patches);
  assert.ok(Result.isSuccess(planned));
  const manifest = (
    settlements: (typeof StackManifest.Encoded)["settlements"],
    stack: (typeof StackManifest.Encoded)["stack"],
  ) =>
    Schema.decodeSync(StackManifest)({
      candidate: sha("f"),
      config: "a".repeat(64),
      run: "r",
      settlements,
      stack,
      upstream: sha("0"),
      version: 1,
    });
  const accepted = (patchId: string, digit: string) => ({
    _tag: "Accepted" as const,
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

await test("strip targets must identify a path beneath the worktree", () => {
  for (const value of [
    ".",
    "./.",
    ".//",
    "src/..",
    String.raw`..\outside`,
    "C:/tmp",
    "file\0name",
    ".git/config",
    "nested/.Git",
  ])
    assert.equal(Schema.is(StripPath)(value), false, value);
  assert.ok(Schema.is(StripPath)(".github/workflows"));
});

await test("branch and run names must survive use inside a Git ref", () => {
  for (const name of [".hidden", "foo.lock/bar", "bad./name"])
    assert.equal(Schema.is(BranchName)(name), false, name);
  for (const name of ["bad..name", "nightly.lock", "trailing."])
    assert.equal(Schema.is(RunId)(name), false, name);
  assert.ok(Schema.is(BranchName)("feature/1.2.3"));
  assert.ok(Schema.is(RunId)("nightly.1"));
});

const forkConfig = (branch: string, sibling: string) =>
  Effect.runSyncExit(
    decodeConfig(
      JSON.stringify({
        fork: { branch, remote: "origin" },
        patches: [
          { branch: "p/a", id: "a" },
          { branch: sibling, id: "b" },
        ],
        upstream: { branch: "main", url: "upstream" },
        version: 1,
      }),
    ),
  );

await test("fork destinations cannot share or shadow a Git ref", () => {
  assert.ok(Exit.isSuccess(forkConfig("main", "p/b")));
  assert.ok(Exit.isFailure(forkConfig("p/a", "p/b")));
  assert.ok(Exit.isFailure(forkConfig("main", "p/a")));
  assert.ok(Exit.isFailure(forkConfig("main", "carry/review/a")));
  assert.ok(Exit.isFailure(forkConfig("main", "carry/review-base/a")));
  assert.ok(Exit.isFailure(forkConfig("carry/review-base", "p/b")));
  assert.ok(Exit.isFailure(forkConfig("carry", "p/b")));
  assert.ok(Exit.isFailure(forkConfig("main", "p/a/nested")));
});

const decodeReview = (input: typeof ReviewManifest.Encoded) =>
  Schema.decodeSync(PromotionManifest)(input);

await test("review manifests validate coverage and dependencies", () => {
  const planned = plan(patches);
  assert.ok(Result.isSuccess(planned));
  const valid = decodeReview({
    config: "a".repeat(64),
    proposals: [
      {
        base: sha("1"),
        patch: "b",
        proposal: sha("2"),
        reason: "changes paths outside patch",
      },
    ],
    run: "r",
    settlements: [
      { _tag: "Accepted", commit: sha("1"), patch: "a", source: sha("3") },
    ],
    upstream: sha("0"),
    version: 1,
  });
  assert.ok(isReviewManifest(valid));
  assert.ok(Result.isSuccess(checkReviewCoverage(planned.success, valid)));

  const missingDep = decodeReview({
    config: "a".repeat(64),
    proposals: [
      {
        base: sha("1"),
        patch: "c",
        proposal: sha("2"),
        reason: "needs review",
      },
    ],
    run: "r",
    settlements: [
      { _tag: "Accepted", commit: sha("1"), patch: "a", source: sha("3") },
    ],
    upstream: sha("0"),
    version: 1,
  });
  assert.ok(isReviewManifest(missingDep));
  assert.ok(Result.isFailure(checkReviewCoverage(planned.success, missingDep)));
});
