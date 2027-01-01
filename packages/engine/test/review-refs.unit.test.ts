import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";

import {
  refTargets,
  reviewBaseRef,
  reviewRef,
  reviewRefTargets,
} from "#src/promote/refs";
import { CarryConfig } from "@carry/domain/config";
import { PatchId, Sha } from "@carry/domain/identifiers";
import { ReviewManifest, StackManifest } from "@carry/domain/settlement";

const sha = (digit: string) => Sha.make(digit.repeat(40));
const patch = (name: string) => PatchId.make(name);

const config = Schema.decodeSync(CarryConfig)({
  fork: { branch: "carry/published", remote: "origin" },
  patches: [
    { branch: "carry/patches/a", id: "a" },
    { branch: "carry/patches/b", droppable: true, id: "b" },
  ],
  upstream: { branch: "main", url: "https://example.com/upstream.git" },
  version: 1,
});

await test("stack promotion pairs review refs with their review-base refs", () => {
  const manifest = Schema.decodeSync(StackManifest)({
    candidate: sha("9"),
    config: "a".repeat(64),
    previous: sha("1"),
    run: "r-1",
    settlements: [
      {
        _tag: "Held",
        commit: sha("2"),
        patch: "a",
        proposal: sha("3"),
        reason: "needs review",
        source: sha("4"),
      },
      {
        _tag: "Dropped",
        patch: "b",
        proposal: sha("5"),
        reason: "needs review",
      },
    ],
    stack: [{ commit: sha("2"), patch: "a" }],
    upstream: sha("0"),
    version: 1,
  });
  const bases = new Map([
    [patch("a"), sha("0")],
    [patch("b"), sha("2")],
  ]);
  const targets = refTargets({ config, manifest }, undefined, bases);
  assert.deepEqual(targets, [
    { ref: "refs/heads/carry/published", to: sha("9") },
    { ref: reviewBaseRef(patch("a")), to: sha("0") },
    { ref: reviewRef(patch("a")), to: sha("3") },
    { ref: reviewBaseRef(patch("b")), to: sha("2") },
    { ref: reviewRef(patch("b")), to: sha("5") },
  ]);
});

await test("review-only promotion targets only review and review-base refs", () => {
  const manifest = Schema.decodeSync(ReviewManifest)({
    config: "a".repeat(64),
    proposals: [
      {
        base: sha("0"),
        patch: "a",
        proposal: sha("3"),
        reason: "out of scope",
      },
    ],
    run: "r-2",
    settlements: [],
    upstream: sha("0"),
    version: 1,
  });
  assert.deepEqual(reviewRefTargets(manifest), [
    { ref: reviewBaseRef(patch("a")), to: sha("0") },
    { ref: reviewRef(patch("a")), to: sha("3") },
  ]);
});
