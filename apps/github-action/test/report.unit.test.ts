import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";

import { StackManifest } from "@carry/domain/settlement";

import { annotations, escapeProperty, renderOutputs } from "../src/report";

await test("reports escape workflow-command syntax", () => {
  assert.equal(escapeProperty("Held a: b,c"), "Held a%3A b%2Cc");
  const manifest = Schema.decodeUnknownSync(StackManifest)({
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
