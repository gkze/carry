/* Pi model provider factories for every provider Carry configures. */
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { opencodeProvider } from "@earendil-works/pi-ai/providers/opencode";
import { radiusProvider } from "@earendil-works/pi-ai/providers/radius";

import type { ModelProvider } from "@carry/domain/config";

const factories = {
  anthropic: anthropicProvider,
  openai: openaiProvider,
  opencode: opencodeProvider,
  radius: radiusProvider,
} satisfies Record<ModelProvider, () => unknown>;

/** Build the Pi provider instance for `provider`. */
export const providerFor = (provider: ModelProvider) => factories[provider]();
