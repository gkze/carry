/*
 * Repair turns on Effect AI: one `generateText` call per turn, with the
 * conversation journaled as encoded Effect AI prompt messages.
 *
 * Tool calls are validated by the toolkit, not before it, so a call to a tool
 * that does not exist comes back to the model as a failed tool result, as it
 * does on Pi, instead of failing the turn.
 */
import { Effect, Layer, Schema } from "effect";
import { LanguageModel, Prompt } from "effect/ai";

import {
  AgentFailure,
  isTransientAgentError,
  RepairAgent,
} from "./repair/agent";
import type { Opening, TurnResponse } from "./repair/agent";

const PromptJson = Schema.toCodecJson(Prompt.Prompt);

const encode = Schema.encodeEffect(PromptJson);

const EncodedMessages = Schema.Struct({ content: Schema.Array(Schema.Json) });

/*
 * The journal decoded the messages as JSON when it replayed earlier turns. A
 * conversation this runtime cannot read is corrupt run state, not a transient
 * failure, so it is a defect.
 */
const decode = (messages: readonly Schema.Json[]) =>
  Schema.decodeUnknownEffect(PromptJson)({ content: messages }).pipe(
    Effect.orDie,
  );

const messagesOf = (prompt: Prompt.Prompt) =>
  encode(prompt).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(EncodedMessages)),
    Effect.map(({ content }) => content),
    Effect.orDie,
  );

const open = (opening: Opening) =>
  Prompt.make([
    { content: opening.instructions, role: "system" },
    { content: opening.request, role: "user" },
  ]);

/** A failed result for every call to a tool the toolkit does not have. */
const unknownToolResults = (
  calls: readonly { readonly id: string; readonly name: string }[],
  known: Readonly<Record<string, unknown>>,
) => {
  const unknown = calls.filter(({ name }) => !Object.hasOwn(known, name));
  return unknown.length === 0
    ? Prompt.empty
    : Prompt.make([
        {
          content: unknown.map(({ id, name }) => ({
            id,
            isFailure: true,
            name,
            providerExecuted: false,
            result: { problem: `there is no tool named ${name}` },
            type: "tool-result" as const,
          })),
          role: "tool",
        },
      ]);
};

/** A repair agent on the language model in the environment. */
export const effectAgent = Layer.effect(
  RepairAgent,
  Effect.gen(function* () {
    const model = yield* LanguageModel.LanguageModel;
    return RepairAgent.of({
      turn: (request) =>
        Effect.gen(function* () {
          const earlier =
            request.history.length === 0
              ? open(request.opening)
              : yield* decode(request.history);
          const prompt =
            request.reminder === undefined
              ? earlier
              : Prompt.concat(
                  earlier,
                  Prompt.make([{ content: request.reminder, role: "user" }]),
                );
          const response = yield* model
            .generateText({
              prompt,
              toolCallValidation: "deferred",
              toolkit: request.toolkit,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new AgentFailure({
                    reason: cause.message,
                    transient: isTransientAgentError(cause.message),
                  }),
              ),
            );
          const calls = response.toolCalls.map((call) => ({
            id: call.id,
            name: call.name,
            params: call.params,
          }));
          const extended = Prompt.concat(
            Prompt.concat(prompt, Prompt.fromResponseParts(response.content)),
            unknownToolResults(calls, request.toolkit.tools),
          );
          const all = yield* messagesOf(extended);
          return {
            messages: all.slice(request.history.length),
            ...(response.usage.inputTokens.total === undefined ||
            response.usage.outputTokens.total === undefined
              ? {}
              : {
                  usage: {
                    input: response.usage.inputTokens.total,
                    output: response.usage.outputTokens.total,
                  },
                }),
            text: response.text,
            toolCalls: calls.map(({ name, params }) => ({ name, params })),
            truncated: response.finishReason === "length",
          } satisfies TurnResponse;
        }),
    });
  }),
);
