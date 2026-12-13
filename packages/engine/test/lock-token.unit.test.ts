import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";

import { LockToken } from "../src/lock-token";

await test("lock tokens round-trip a positive PID and unique owner", () => {
  const owner = "b36f70a9-aed6-4134-b611-aa868da3dab3";
  const decode = Schema.decodeUnknownSync(LockToken);
  const encoded = Schema.encodeSync(LockToken)([42, ":", owner]);
  assert.equal(encoded, `42:${owner}`);
  assert.deepEqual(decode(encoded), [42, ":", owner]);
  for (const pid of ["0", "-1", "3.5", "1e3", "2147483648", "01"])
    assert.throws(() => decode(`${pid}:${owner}`));
  assert.throws(() => decode("42:garbage"));
});
