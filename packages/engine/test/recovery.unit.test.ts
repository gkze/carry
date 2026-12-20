import assert from "node:assert/strict";
import { test } from "node:test";

import { uniqueRegression, recoveryAllowed } from "#src/recovery-policy";

await test("repair requires a unique passing base and failing patch", () => {
  const regression = { basePassed: true, id: "typography", reproduced: true };
  assert.equal(uniqueRegression([regression]), "typography");
  assert.equal(
    uniqueRegression([regression, { ...regression, id: "other" }]),
    undefined,
  );
  assert.equal(
    uniqueRegression([{ ...regression, basePassed: false }]),
    undefined,
  );
  assert.equal(
    uniqueRegression([{ ...regression, reproduced: false }]),
    undefined,
  );
});

await test("reject stale, recursive and mismatched downstream recovery", () => {
  const previous = { candidate: "a", config: "b", upstream: "c" };
  const capture = { config: "b", previous: "a", upstream: "c" };
  assert.ok(recoveryAllowed(previous, capture));
  for (const change of [{ previous: "x" }, { config: "x" }, { upstream: "x" }])
    assert.equal(recoveryAllowed(previous, { ...capture, ...change }), false);
  assert.equal(
    recoveryAllowed({ ...previous, recoveredFrom: "x" }, capture),
    false,
  );
});
