import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { Effect, Schema } from "effect";

// Pi declares the arrays inside messages as mutable.
const list = <Item extends Schema.Constraint>(item: Item) =>
  Schema.mutable(Schema.Array(item));
const optionalString = Schema.optionalKey(Schema.String);
const optionalNumber = Schema.optionalKey(Schema.Number);

const text = Schema.Struct({
  text: Schema.String,
  textSignature: optionalString,
  type: Schema.Literal("text"),
});
const image = Schema.Struct({
  data: Schema.String,
  mimeType: Schema.String,
  type: Schema.Literal("image"),
});
const input = list(Schema.Union([text, image]));
const thinking = Schema.Struct({
  redacted: Schema.optionalKey(Schema.Boolean),
  thinking: Schema.String,
  thinkingSignature: optionalString,
  type: Schema.Literal("thinking"),
});
const toolCall = Schema.Struct({
  arguments: Schema.JsonObject,
  argumentsError: optionalString,
  id: Schema.String,
  name: Schema.String,
  namespace: optionalString,
  thoughtSignature: optionalString,
  type: Schema.Literal("toolCall"),
});

const counts = {
  cacheRead: Schema.Number,
  cacheWrite: Schema.Number,
  input: Schema.Number,
  output: Schema.Number,
};
const usage = Schema.Struct({
  ...counts,
  cacheWrite1h: optionalNumber,
  cost: Schema.Struct({
    ...counts,
    total: Schema.Number,
    totalFromProvider: Schema.optionalKey(Schema.Boolean),
  }),
  reasoning: optionalNumber,
  totalTokens: Schema.Number,
});

const tool = Schema.Struct({
  constrainedSampling: Schema.optionalKey(
    Schema.Union([
      Schema.Literal(false),
      Schema.Struct({
        strict: Schema.Literals(["prefer", "require"]),
        type: Schema.Literal("json_schema"),
      }),
      Schema.Struct({
        type: Schema.Literal("grammar"),
        variants: Schema.Struct({
          openai_lark: optionalString,
          openai_regex: optionalString,
        }),
      }),
    ]),
  ),
  description: Schema.String,
  name: Schema.String,
  parameters: Schema.JsonObject,
});
const system = Schema.Struct({
  content: Schema.Union([Schema.String, list(text)]),
  role: Schema.Literal("system"),
  sections: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
  ),
  timestamp: Schema.Number,
  toolsAdded: Schema.optionalKey(list(tool)),
  toolsRemoved: Schema.optionalKey(
    list(Schema.Struct({ name: Schema.String })),
  ),
});
const user = Schema.Struct({
  content: Schema.Union([Schema.String, input]),
  role: Schema.Literal("user"),
  timestamp: Schema.Number,
});

const diagnostic = Schema.Struct({
  details: Schema.optionalKey(Schema.JsonObject),
  error: Schema.optionalKey(
    Schema.Struct({
      code: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
      message: Schema.String,
      name: optionalString,
      stack: optionalString,
    }),
  ),
  timestamp: Schema.Number,
  type: Schema.String,
});
const deferred = Schema.Struct({
  api: Schema.String,
  data: Schema.optionalKey(Schema.Json),
  expiresAt: optionalNumber,
  id: Schema.String,
  modelId: Schema.String,
  pollAfterMs: optionalNumber,
  provider: Schema.String,
});
const assistant = Schema.Struct({
  api: Schema.String,
  content: list(Schema.Union([text, thinking, toolCall])),
  deferred: Schema.optionalKey(deferred),
  diagnostics: Schema.optionalKey(list(diagnostic)),
  durationMs: optionalNumber,
  endTurn: Schema.optionalKey(Schema.Boolean),
  errorMessage: optionalString,
  model: Schema.String,
  provider: Schema.String,
  providerThinkingLevel: optionalString,
  rawStopReason: optionalString,
  responseId: optionalString,
  responseModel: optionalString,
  role: Schema.Literal("assistant"),
  stopReason: Schema.Literals([
    "pending",
    "stop",
    "length",
    "toolUse",
    "error",
    "aborted",
    "deferred",
  ]),
  thinkingLevel: Schema.optionalKey(
    Schema.Literals([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]),
  ),
  timestamp: Schema.Number,
  usage,
});

const nestedCall = Schema.Struct({
  arguments: Schema.optionalKey(Schema.JsonObject),
  argumentsBytes: optionalNumber,
  durationMs: optionalNumber,
  error: optionalString,
  id: Schema.String,
  name: Schema.String,
  status: Schema.Literals(["ok", "error", "unfinished"]),
});
const toolResult = Schema.Struct({
  content: input,
  details: Schema.optionalKey(Schema.Json),
  durationMs: optionalNumber,
  isError: Schema.Boolean,
  nestedCalls: Schema.optionalKey(
    Schema.Struct({ calls: list(nestedCall), complete: Schema.Boolean }),
  ),
  role: Schema.Literal("toolResult"),
  timestamp: Schema.Number,
  toolCallId: Schema.String,
  toolName: Schema.String,
  usage: Schema.optionalKey(usage),
});

const message = Schema.Union([
  system,
  user,
  assistant,
  toolResult,
]) satisfies Schema.Schema<AgentMessage>;

// Validate in place: decoding a struct would discard unnamed provider fields.
const isTranscript = Schema.is(Schema.Array(message));

/** Journaled messages as Pi messages; anything else is corrupt. */
export const transcript = (
  history: readonly Schema.Json[],
): Effect.Effect<readonly AgentMessage[]> =>
  isTranscript(history)
    ? Effect.succeed(history)
    : Effect.die(new Error("the journaled Pi conversation is malformed"));
