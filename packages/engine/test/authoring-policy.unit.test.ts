import assert from "node:assert/strict";
import { test } from "node:test";

import { pushUpdates } from "#src/authoring/policy";

await test("push checks use destination branches and exact source objects", () => {
  const sha = "a".repeat(40);
  const zero = "0".repeat(40);
  assert.deepEqual(
    pushUpdates(
      `HEAD ${sha} refs/heads/topic ${zero}\n` +
        `(delete) ${zero} refs/heads/old ${sha}\n` +
        `refs/tags/v ${sha} refs/tags/v ${zero}\n`,
    ),
    [{ ref: "refs/heads/topic", tip: sha }],
  );
  assert.equal(pushUpdates("HEAD nope refs/heads/topic invalid"), undefined);
});
