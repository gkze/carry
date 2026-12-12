// Boundary provider layers are built with test keys and no network.
import assert from "node:assert/strict";
import { test } from "node:test";

import { ConfigProvider, Effect, Exit, Layer, Schema } from "effect";

import { ModelSpec } from "@carry/domain/config";
import { repairAgent } from "@carry/models/agent";
import { languageModel } from "@carry/models/model";

const decodeModel = Schema.decodeUnknownSync(ModelSpec);

const build = (env: Readonly<Record<string, string>>, model: string) =>
  Effect.runPromiseExit(
    Layer.build(
      languageModel({
        harness: "effect",
        maxTurns: 1,
        model: decodeModel(model),
      }),
    ).pipe(
      Effect.scoped,
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
    ),
  );

await test("a missing provider key is a typed, early failure", async () => {
  const missing = await build({}, "anthropic/claude");
  assert.ok(Exit.isFailure(missing));
  assert.match(String(missing.cause), /ModelUnavailable/u);
  const openai = await build({}, "openai/gpt");
  assert.ok(Exit.isFailure(openai));
  assert.match(String(openai.cause), /ModelUnavailable/u);
});

await test("a present key builds the model without a network call", async () => {
  const built = await build({ ANTHROPIC_API_KEY: "test" }, "anthropic/claude");
  assert.ok(Exit.isSuccess(built));
});

const buildAgent = (env: Readonly<Record<string, string>>, model: string) =>
  Effect.runPromiseExit(
    Layer.build(
      repairAgent({ harness: "pi", maxTurns: 1, model: decodeModel(model) }),
    ).pipe(
      Effect.scoped,
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
    ),
  );

await test("the Pi harness needs the provider key and a model Pi knows", async () => {
  const missing = await buildAgent({}, "anthropic/claude-sonnet-4-5");
  assert.ok(Exit.isFailure(missing));
  assert.match(String(missing.cause), /ModelUnavailable/u);
  const unknown = await buildAgent(
    { ANTHROPIC_API_KEY: "test" },
    "anthropic/no-such-model",
  );
  assert.ok(Exit.isFailure(unknown));
  assert.match(String(unknown.cause), /ModelUnavailable/u);
  const built = await buildAgent(
    { ANTHROPIC_API_KEY: "test" },
    "anthropic/claude-sonnet-4-5",
  );
  assert.ok(Exit.isSuccess(built));
});

await test("opencode and radius providers resolve through Pi and reject effect harness", async () => {
  const opencode = await buildAgent(
    { OPENCODE_API_KEY: "test" },
    "opencode/claude-sonnet-4-6",
  );
  assert.ok(Exit.isSuccess(opencode));
  const radius = await buildAgent(
    { RADIUS_API_KEY: "test" },
    "radius/balanced",
  );
  assert.ok(Exit.isSuccess(radius));
  const wrongHarness = await build(
    { OPENCODE_API_KEY: "test" },
    "opencode/claude-sonnet-4-6",
  );
  assert.ok(Exit.isFailure(wrongHarness));
  assert.match(String(wrongHarness.cause), /requires repair\.harness = "pi"/u);
});
