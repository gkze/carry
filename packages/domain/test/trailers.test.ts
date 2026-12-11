import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseTrailers,
  trailerValues,
  withTrailers,
} from "@carry/domain/trailers";

await test("reads only a final paragraph made entirely of trailers", () => {
  assert.deepEqual(trailerValues("fix\n\nbody\n\nPatch-Id: a\n", "patch-id"), [
    "a",
  ]);
  assert.deepEqual(parseTrailers("fix\n\nSee: this is prose\nand more\n"), []);
  assert.deepEqual(parseTrailers("Patch-Id: a\n"), []);
  assert.deepEqual(
    parseTrailers("fix\n\nPatch-Id: a\nCo-authored-by: X <x@y>\n"),
    [
      { key: "Patch-Id", value: "a" },
      { key: "Co-authored-by", value: "X <x@y>" },
    ],
  );
});

await test("rewrites trailers without touching the body", () => {
  const original = "fix\n\nbody text\n\nPatch-Id: a\nPatch-Source: old\n";
  assert.equal(
    withTrailers(original, [{ key: "Patch-Source", value: "new" }]),
    "fix\n\nbody text\n\nPatch-Id: a\nPatch-Source: new\n",
  );
  assert.equal(
    withTrailers(original, [], ["Patch-Source"]),
    "fix\n\nbody text\n\nPatch-Id: a\n",
  );
  assert.equal(
    withTrailers("fix\n", [{ key: "Patch-Id", value: "a" }]),
    "fix\n\nPatch-Id: a\n",
  );
  const crlf = "fix\r\n\r\nbody\r\n\r\nPatch-Id: a\r\nPatch-Source: old\r\n";
  assert.deepEqual(trailerValues(crlf, "Patch-Id"), ["a"]);
  assert.equal(
    withTrailers(crlf, [{ key: "Patch-Source", value: "new" }]),
    "fix\n\nbody\n\nPatch-Id: a\nPatch-Source: new\n",
  );
});
