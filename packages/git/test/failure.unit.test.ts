import assert from "node:assert/strict";
import { test } from "node:test";

import { failureDetails, isTransient } from "#src/failure";

await test("only structured libgit2 metadata drives classification", () => {
  const reason = "failure; class=Net (12); code=Retry (-32)";
  const plain = failureDetails(new Error(reason));
  assert.deepEqual(plain, { reason });
  assert.equal(isTransient(plain), false);

  const metadata = {
    gitClass: "Os",
    gitCode: "NotFound",
    rawClass: 2,
    rawCode: -3,
  };
  const native = failureDetails(Object.assign(new Error(reason), metadata));
  assert.deepEqual(native, { ...metadata, reason });
  assert.equal(isTransient(native), false);
  assert.equal(isTransient({ ...native, gitCode: "Timeout" }), true);
});

await test("the raw retry code survives git2's generic error mapping", () => {
  const failure = {
    gitClass: "None",
    gitCode: "GenericError",
    reason: "retry",
  };
  assert.equal(isTransient({ ...failure, rawCode: -1 }), false);
  assert.equal(isTransient({ ...failure, rawCode: -32 }), true);
});

await test("transport exceptions stay confined to their native class", () => {
  const reason = "unexpected status code: 404";
  assert.equal(isTransient({ gitClass: "Http", reason }), false);
  assert.equal(
    isTransient({ gitClass: "Http", reason: "status code: 429" }),
    true,
  );
  assert.equal(isTransient({ gitClass: "Net", reason }), true);
  assert.equal(
    isTransient({ gitClass: "Net", reason: "unsupported URL protocol" }),
    false,
  );
});
