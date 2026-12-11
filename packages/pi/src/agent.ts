/*
 * Repair turns on the Pi agent runtime (pi-agent-core and pi-ai).
 *
 * Each turn builds a fresh Pi agent from the journaled conversation, lets it
 * make exactly one model request, runs the requested tool calls through
 * Carry's toolkit, and returns the Pi messages the turn added. Pi keeps nothing
 * between turns: the workflow journal is the only record, so Pi needs none of
 * its own session or durability machinery.
 *
 * Pi vocabulary stays in this module. Carry's tools, their confinement, the
 * turn's time limit, its retries, and what a response means all stay in the
 * engine; Pi sees the tools only as JSON Schema declarations whose calls are
 * handed back to the Effect toolkit.
 */
import { Agent } from "@earendil-works/pi-agent-core";
import type {
  AgentMessage,
  AgentTool,
  AgentToolResult,
  StreamFn,
} from "@earendil-works/pi-agent-core";
import { createModels } from "@earendil-works/pi-ai";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { Effect, Layer, Option, Redacted, Schema, Stream } from "effect";
import type { Context } from "effect";
import { Tool } from "effect/ai";
import type { Toolkit } from "effect/ai";

import type { ModelProvider, ModelRef } from "@carry/domain/config";
import { ModelUnavailable } from "@carry/engine/errors";
import {
  AgentFailure,
  isTransientAgentError,
  RepairAgent,
} from "@carry/engine/repair-agent";
import type { RepairTools, TurnResponse } from "@carry/engine/repair-agent";

/** A Pi model and the stream function that reaches it. */
export interface PiRuntime {
  /** Sent as the provider's API key; absent for keyless test providers. */
  readonly apiKey?: Redacted.Redacted;
  readonly model: Model<Api>;
  readonly stream: StreamFn;
}

const providerFactories = {
  anthropic: anthropicProvider,
  openai: openaiProvider,
} satisfies Record<ModelProvider, () => unknown>;

/**
 * The Pi runtime for a policy's typed model reference. Pi resolves the model in
 * its own catalog, so a model Pi does not know is unavailable before any turn.
 */
export const piRuntime = (model: ModelRef, apiKey: Redacted.Redacted) =>
  Effect.gen(function* () {
    const models = createModels();
    models.setProvider(providerFactories[model.provider]());
    const found = models.getModel(model.provider, model.name);
    if (found === undefined)
      return yield* new ModelUnavailable({
        reason: `Pi does not know the model ${model.provider}/${model.name}`,
      });
    return {
      apiKey,
      model: found,
      stream: (target, context, options) =>
        models.streamSimple(target, context, options),
    } satisfies PiRuntime;
  });

const roles = Schema.Literals(["system", "user", "assistant", "toolResult"]);

const hasRoles = Schema.is(Schema.Array(Schema.Struct({ role: roles })));

/*
 * Only the roles are checked: Pi owns the rest of its message format, and a
 * decoding schema would strip the fields it does not name. The journal wrote
 * the conversation from Pi's own transcript, so this guards against corrupt
 * run state rather than untrusted input.
 */
const isTranscript = (value: unknown): value is readonly AgentMessage[] =>
  hasRoles(value);

/** Journaled messages as Pi messages; anything else is corrupt. */
const transcript = (history: readonly Schema.Json[]) =>
  isTranscript(history)
    ? Effect.succeed(history)
    : Effect.die(new Error("the journaled Pi conversation is malformed"));

const isJson = Schema.is(Schema.Json);

/** Pi messages as plain JSON, without the fields JSON cannot hold. */
const toJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.Json)),
);

const text = (message: AssistantMessage) =>
  message.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("");

const toolCalls = (message: AssistantMessage) =>
  message.content.flatMap((block) =>
    block.type === "toolCall"
      ? [{ name: block.name, params: block.arguments }]
      : [],
  );

/** Carry's toolkit as Pi tools whose calls run through the toolkit. */
const piTools = (
  toolkit: Toolkit.WithHandler<RepairTools>,
  services: Context.Context<never>,
): AgentTool[] =>
  Object.values(toolkit.tools).map((tool) => ({
    description: Tool.getDescription(tool) ?? tool.name,
    execute: async (toolCallId, params, signal) => {
      /*
       * Pi validated the arguments against the tool's JSON Schema; the toolkit
       * decodes them again with the tool's own schema.
       */
      if (!isJson(params)) throw new Error("the arguments are not JSON");
      const final = await Effect.runPromiseWith(services)(
        toolkit.handle(tool.name, params, toolCallId).pipe(
          Effect.flatMap((results) =>
            results.pipe(
              Stream.filter((result) => !result.preliminary),
              Stream.runLast,
            ),
          ),
        ),
        signal === undefined ? undefined : { signal },
      );
      return Option.match(final, {
        onNone: (): AgentToolResult => {
          throw new Error(`${tool.name} returned no result`);
        },
        onSome: (result): AgentToolResult => ({
          content: [
            { text: JSON.stringify(result.encodedResult), type: "text" },
          ],
          details: undefined,
          isError: result.isFailure,
        }),
      });
    },
    /* The tools change one worktree, so they run one at a time. */
    executionMode: "sequential",
    label: tool.name,
    name: tool.name,
    parameters: Tool.getJsonSchema(tool),
  }));

/** Run one Pi turn from `messages`, stopping after the model's first answer. */
const runTurn = (
  runtime: PiRuntime,
  messages: readonly AgentMessage[],
  options: { readonly systemPrompt: string; readonly tools: AgentTool[] },
) =>
  Effect.tryPromise({
    catch: (cause) => {
      const reason = cause instanceof Error ? cause.message : String(cause);
      return new AgentFailure({
        reason,
        transient: isTransientAgentError(reason),
      });
    },
    try: async (signal) => {
      const key = runtime.apiKey;
      const agent = new Agent({
        finishTurn: () => ({ action: "end" }),
        ...(key === undefined ? {} : { getApiKey: () => Redacted.value(key) }),
        initialState: {
          messages: [...messages],
          model: runtime.model,
          systemPrompt: options.systemPrompt,
          tools: options.tools,
        },
        streamFn: runtime.stream,
        toolExecution: "sequential",
      });
      const abort = () => {
        agent.abort();
      };
      if (signal.aborted) throw new Error("repair turn aborted");
      signal.addEventListener("abort", abort, { once: true });
      try {
        await agent.continue();
      } finally {
        signal.removeEventListener("abort", abort);
      }
      return agent.state;
    },
  });

/** A repair agent that runs every turn on `runtime`. */
export const piAgent = (runtime: PiRuntime) =>
  Layer.succeed(
    RepairAgent,
    RepairAgent.of({
      turn: (request) =>
        Effect.gen(function* () {
          const earlier: readonly AgentMessage[] =
            request.history.length === 0
              ? [
                  {
                    content: request.opening.request,
                    role: "user" as const,
                    timestamp: 0,
                  },
                ]
              : yield* transcript(request.history);
          const previous: readonly AgentMessage[] =
            request.reminder === undefined
              ? earlier
              : [
                  ...earlier,
                  { content: request.reminder, role: "user", timestamp: 0 },
                ];
          const services = yield* Effect.context();
          const state = yield* runTurn(runtime, previous, {
            systemPrompt: request.opening.instructions,
            tools: piTools(request.toolkit, services),
          });
          if (state.errorMessage !== undefined)
            return yield* new AgentFailure({
              reason: state.errorMessage,
              transient: isTransientAgentError(state.errorMessage),
            });
          const answer = state.messages
            .slice(previous.length)
            .findLast(
              (message): message is AssistantMessage =>
                message.role === "assistant",
            );
          if (answer === undefined)
            return yield* new AgentFailure({
              reason: "the model returned no answer",
              transient: true,
            });
          const added = yield* toJson(
            JSON.stringify(state.messages.slice(request.history.length)),
          ).pipe(Effect.orDie);
          return {
            messages: added,
            text: text(answer),
            toolCalls: toolCalls(answer),
            truncated: answer.stopReason === "length",
          } satisfies TurnResponse;
        }),
    }),
  );
