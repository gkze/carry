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
import { LanguageModel } from "effect/ai";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { parseModel } from "@carry/domain/config";
import type { ModelProvider, RepairPolicy } from "@carry/domain/config";
import { ModelUnavailable } from "@carry/engine/errors";

const keyVariable: Readonly<Record<ModelProvider, string>> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
};

const requireModel = (
  model: string,
): Effect.Effect<
  NonNullable<ReturnType<typeof parseModel>>,
  ModelUnavailable
> => {
  const parsed = parseModel(model);
  if (parsed === undefined)
    return Effect.fail(
      new ModelUnavailable({ reason: `unsupported model ${model}` }),
    );
  return Effect.succeed(parsed);
};

/** The provider's API key for `policy`, read from the environment. */
export const apiKey = (policy: RepairPolicy) =>
  requireModel(policy.model).pipe(
    Effect.flatMap(({ provider }) =>
      Config.Redacted(keyVariable[provider]).pipe(
        Effect.catchTag("ConfigError", (cause) =>
          Effect.fail(new ModelUnavailable({ reason: cause.message })),
        ),
      ),
    ),
  );

/** The model for `policy`, using the provider's key from the environment. */
export const languageModel = (policy: RepairPolicy) =>
  Layer.unwrap(
    requireModel(policy.model).pipe(
      Effect.map(({ name, provider }) => {
        const key = Config.Redacted(keyVariable[provider]);
        const model =
          provider === "openai"
            ? OpenAiLanguageModel.layer({ model: name }).pipe(
                Layer.provide(OpenAiClient.layerConfig({ apiKey: key })),
              )
            : AnthropicLanguageModel.layer({ model: name }).pipe(
                Layer.provide(AnthropicClient.layerConfig({ apiKey: key })),
              );
        return model.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.catchTag("ConfigError", (cause) =>
            Layer.effect(
              LanguageModel.LanguageModel,
              Effect.fail(new ModelUnavailable({ reason: cause.message })),
            ),
          ),
        );
      }),
    ),
  );
