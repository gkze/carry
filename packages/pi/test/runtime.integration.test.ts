// Boundary Pi resolves models through its provider registry.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit, Redacted } from "effect";

import { piRuntime } from "@carry/pi/agent";

await test("a model Pi does not know is unavailable up front", async () => {
  const unknown = await Effect.runPromiseExit(
    piRuntime(
      { name: "no-such-model", provider: "anthropic" },
      Redacted.make("test"),
    ),
  );
  assert.ok(Exit.isFailure(unknown));
  assert.match(String(unknown.cause), /ModelUnavailable/u);
  const known = await Effect.runPromiseExit(
    piRuntime(
      { name: "claude-sonnet-4-5", provider: "anthropic" },
      Redacted.make("test"),
    ),
  );
  assert.ok(Exit.isSuccess(known));
});
