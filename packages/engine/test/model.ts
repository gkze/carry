/* A scripted language model, so repair tests exercise the real tool loop. */
import { Effect, Layer, Stream } from "effect";
import { LanguageModel } from "effect/ai";
import type { Prompt, Response } from "effect/ai";

import { effectAgent } from "@carry/engine/effect-agent";

export interface ScriptedCall {
  readonly name: string;
  readonly params: Readonly<Record<string, unknown>>;
}

export interface ScriptedTurn {
  readonly calls?: readonly ScriptedCall[];
  readonly text?: string;
}

const usage = { inputTokens: { total: 1 }, outputTokens: { total: 1 } };

/**
 * A model that answers the nth request with the nth scripted turn and records
 * every prompt it was sent, as the Effect AI repair agent.
 */
export const scripted = (turns: readonly ScriptedTurn[]) => {
  const prompts: Prompt.Prompt[] = [];
  const answer = (prompt: Prompt.Prompt): Response.PartEncoded[] => {
    const index = prompts.length;
    prompts.push(prompt);
    const { calls = [], text = "" } = turns[index] ?? {};
    return [
      ...calls.map(({ name, params }, call): Response.PartEncoded => ({
        id: `call-${String(index)}-${String(call)}`,
        name,
        params,
        providerExecuted: false,
        type: "tool-call",
      })),
      ...(text === "" ? [] : [{ text, type: "text" } as const]),
      {
        reason: calls.length > 0 ? "tool-calls" : "stop",
        type: "finish",
        usage,
      },
    ];
  };
  const model = Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: (options) => Effect.sync(() => answer(options.prompt)),
      streamText: () => Stream.die("streaming is not scripted"),
    }),
  );
  return { agent: effectAgent.pipe(Layer.provide(model)), prompts };
};
