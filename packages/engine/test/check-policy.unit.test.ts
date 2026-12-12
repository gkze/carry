import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import {
  commandEnvironment,
  withDeadline,
  timedOutStatus,
} from "../src/check-policy";

await test("checks see only inherited and explicitly allowed variables", () => {
  const env = commandEnvironment(
    { environment: ["CARRY_ALLOWED", "UNSET"], timeoutMinutes: 1 },
    { CARRY_ALLOWED: "visible", CARRY_TOKEN: "forge-secret", PATH: "bin" },
  );
  assert.deepEqual(env, { CARRY_ALLOWED: "visible", PATH: "bin" });
});

await test("a stalled check is interrupted at the configured deadline", async () => {
  const program = Effect.gen(function* () {
    const child = yield* Effect.never.pipe(
      withDeadline({ environment: [], timeoutMinutes: 1 }),
      Effect.forkChild,
    );
    yield* TestClock.adjust("59 seconds");
    assert.equal(child.pollUnsafe(), undefined);
    yield* TestClock.adjust("1 second");
    const result = yield* Fiber.join(child);

    assert.equal(result.exitCode, timedOutStatus);
  });
  await Effect.runPromise(program.pipe(Effect.provide(TestClock.layer())));
});
