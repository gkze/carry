import assert from "node:assert/strict";
import { test } from "node:test";

import { Result } from "effect";

import {
  evaluateClaim,
  formatRunMarker,
  parseRunMarker,
} from "#src/journal-policy";
import { ConfigDigest } from "@carry/domain/identifiers";

const digestA = ConfigDigest.make("a".repeat(64));
const digestB = ConfigDigest.make("b".repeat(64));

await test("run markers round-trip new format and accept legacy digests", () => {
  const formatted = formatRunMarker(digestA, "per-run");
  const parsed = parseRunMarker(formatted);
  assert.ok(Result.isSuccess(parsed));
  assert.deepEqual(parsed.success, { config: digestA, journal: "per-run" });

  const legacy = parseRunMarker(`${digestB}\n`);
  assert.ok(Result.isSuccess(legacy));
  assert.deepEqual(legacy.success, { config: digestB, journal: "legacy" });

  assert.ok(Result.isFailure(parseRunMarker("   \n")));
  assert.ok(Result.isFailure(parseRunMarker("not a digest")));
  assert.ok(Result.isFailure(parseRunMarker("{broken")));
  assert.ok(Result.isFailure(parseRunMarker('{"config":123}')));
  assert.ok(
    Result.isFailure(
      parseRunMarker(
        `{"config":"${digestA}","journal":"per-run","extra":true}`,
      ),
    ),
  );
});

await test("a populated run without a marker cannot be claimed", () => {
  const decision = evaluateClaim({
    config: digestB,
    existing: "unmarked",
    pruned: false,
    run: "r1",
  });
  assert.equal(decision._tag, "Refuse");
  assert.match(decision.reason, /missing configuration marker/u);
});

await test("claim policy guards pruned identities and config changes", () => {
  assert.deepEqual(
    evaluateClaim({
      config: digestA,
      existing: undefined,
      pruned: false,
      run: "r1",
    }),
    { _tag: "Claim", marker: { config: digestA, journal: "per-run" } },
  );

  assert.deepEqual(
    evaluateClaim({
      config: digestA,
      existing: { config: digestA, journal: "legacy" },
      pruned: false,
      run: "r1",
    }),
    { _tag: "AlreadyClaimed" },
  );

  const mismatch = evaluateClaim({
    config: digestB,
    existing: { config: digestA, journal: "per-run" },
    pruned: false,
    run: "r1",
  });
  assert.equal(mismatch._tag, "Refuse");
  assert.match(mismatch.reason, /another configuration/u);

  const reusedSame = evaluateClaim({
    config: digestA,
    existing: undefined,
    pruned: true,
    run: "r1",
  });
  assert.equal(reusedSame._tag, "Refuse");
  assert.match(reusedSame.reason, /already pruned/u);

  const reusedLeftover = evaluateClaim({
    config: digestA,
    existing: { config: digestA, journal: "per-run" },
    pruned: true,
    run: "r1",
  });
  assert.equal(reusedLeftover._tag, "Refuse");
  assert.match(reusedLeftover.reason, /already pruned/u);
});

await test("a remote journal cannot silently replace a local run or switch URL", () => {
  const input = {
    config: digestA,
    existing: { config: digestA, journal: "per-run" as const },
    pruned: false,
    run: "daily",
  };
  const remote = "libsql://daily.turso.io";
  const encoded = formatRunMarker(digestA, "per-run", remote);
  const parsed = parseRunMarker(encoded);
  assert.ok(Result.isSuccess(parsed));
  assert.deepEqual(parsed.success, { ...input.existing, remote });
  assert.equal(
    evaluateClaim({
      ...input,
      existing: parsed.success,
      remote: "libsql://other.turso.io",
    })._tag,
    "Refuse",
  );
  assert.equal(evaluateClaim({ ...input, remote })._tag, "Refuse");
  assert.equal(
    evaluateClaim({ ...input, existing: { ...input.existing, remote } })._tag,
    "Refuse",
  );
  assert.equal(
    evaluateClaim({ ...input, existing: { ...input.existing, remote }, remote })
      ._tag,
    "AlreadyClaimed",
  );
});
