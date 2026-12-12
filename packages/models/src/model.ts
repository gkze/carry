/*
 * The language model a repair policy names, as an Effect AI layer. The policy
 * names `<provider>/<model>`; the provider's API key comes from the host's
 * environment (`ANTHROPIC_API_KEY` or `OPENAI_API_KEY`), never from the
 * fork's configuration.
 */
import * as AnthropicClient from "@effect/ai-anthropic/AnthropicClient";
import * as AnthropicLanguageModel from "@effect/ai-anthropic/AnthropicLanguageModel";
import * as OpenAiClient from "@effect/ai-openai/OpenAiClient";
import * as OpenAiLanguageModel from "@effect/ai-openai/OpenAiLanguageModel";
import { Config, Effect, Layer } from "effect";
import type { Redacted } from "effect";
import { LanguageModel } from "effect/ai";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import type { ModelProvider, RepairPolicy } from "@carry/domain/config";
import { ModelUnavailable } from "@carry/engine/errors";

const keyVariable: Readonly<Record<ModelProvider, string>> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  opencode: "OPENCODE_API_KEY",
  radius: "RADIUS_API_KEY",
};

const effectModelLayer = {
  anthropic: (model: string, key: Config.Config<Redacted.Redacted>) =>
    AnthropicLanguageModel.layer({ model }).pipe(
      Layer.provide(AnthropicClient.layerConfig({ apiKey: key })),
    ),
  openai: (model: string, key: Config.Config<Redacted.Redacted>) =>
    OpenAiLanguageModel.layer({ model }).pipe(
      Layer.provide(OpenAiClient.layerConfig({ apiKey: key })),
    ),
};

/** The provider's API key for `policy`, read from the environment. */
export const apiKey = (policy: RepairPolicy) =>
  Config.Redacted(keyVariable[policy.model.provider]).pipe(
    Effect.catchTag("ConfigError", (cause) =>
      Effect.fail(new ModelUnavailable({ reason: cause.message })),
    ),
  );

/** The model for `policy`, using the provider's key from the environment. */
export const languageModel = (policy: RepairPolicy) => {
  const { name, provider } = policy.model;
  if (provider !== "anthropic" && provider !== "openai")
    return Layer.effect(
      LanguageModel.LanguageModel,
      Effect.fail(
        new ModelUnavailable({
          reason: `provider ${provider} requires repair.harness = "pi"`,
        }),
      ),
    );
  const key = Config.Redacted(keyVariable[provider]);
  return effectModelLayer[provider](name, key).pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.catchTag("ConfigError", (cause) =>
      Layer.effect(
        LanguageModel.LanguageModel,
        Effect.fail(new ModelUnavailable({ reason: cause.message })),
      ),
    ),
  );
};
