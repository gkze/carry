import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";

import {
  annotations,
  blockedReviewOutputs,
  escapeProperty,
  promoteOutputs,
  refreshOutputs,
  renderOutputs,
} from "#src/report";
import { ReviewManifest, StackManifest } from "@carry/domain/settlement";

await test("reports escape workflow-command syntax", () => {
  assert.equal(escapeProperty("Held a: b,c"), "Held a%3A b%2Cc");
  const manifest = Schema.decodeSync(StackManifest)({
    candidate: "0".repeat(40),
    config: "a".repeat(64),
    run: "r",
    settlements: [
      { _tag: "Dropped", patch: "alpha", reason: "100%\n::stop-commands::x" },
    ],
    stack: [],
    upstream: "0".repeat(40),
    version: 1,
  });
  const [line] = annotations(manifest);
  assert.equal(
    line,
    "::warning title=Dropped alpha::100%25%0A::stop-commands::x",
  );
  assert.equal(
    renderOutputs({ held: "a\nb" }, () => "END"),
    "held<<END\na\nb\nEND\n",
  );
});

await test("refresh and promote outputs expose review patch lists", () => {
  const stack = Schema.decodeSync(StackManifest)({
    candidate: "1".repeat(40),
    config: "a".repeat(64),
    run: "r-1",
    settlements: [
      {
        _tag: "Held",
        commit: "2".repeat(40),
        patch: "alpha",
        proposal: "3".repeat(40),
        reason: "needs review",
        source: "4".repeat(40),
      },
      { _tag: "Dropped", patch: "beta", reason: "conflicts" },
    ],
    stack: [{ commit: "2".repeat(40), patch: "alpha" }],
    upstream: "0".repeat(40),
    version: 1,
  });
  assert.equal(
    refreshOutputs(stack, "/tmp/manifest.json", "/tmp/transfer.git").reviews,
    "alpha",
  );

  const review = Schema.decodeSync(ReviewManifest)({
    config: "a".repeat(64),
    proposals: [
      {
        base: "0".repeat(40),
        patch: "alpha",
        proposal: "3".repeat(40),
        reason: "out of scope",
      },
    ],
    run: "r-2",
    settlements: [],
    upstream: "0".repeat(40),
    version: 1,
  });
  assert.deepEqual(
    blockedReviewOutputs(review, "/tmp/reviews.json", "/tmp/transfer.git"),
    {
      manifest: "/tmp/reviews.json",
      reviews: "alpha",
      run: "r-2",
      transfer: "/tmp/transfer.git",
    },
  );
  assert.deepEqual(
    promoteOutputs(review, { _tag: "Promoted", guarantee: "atomic", refs: [] }),
    {
      candidate: "",
      guarantee: "atomic",
      promotion: "Promoted",
      reviews: "alpha",
    },
  );
});
