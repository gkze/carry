/*
 * The seam between a repair and the agent runtime that runs its model turns.
 *
 * Carry owns everything a turn means: the opening instructions, the tools and
 * their confinement, the worktree, the time limit and retries, and how a
 * response settles the repair. A runtime owns one model turn: it sends the
 * conversation, runs the tool calls the model makes through the given toolkit,
 * and returns the conversation extended by that turn.
 *
 * The conversation is a list of messages in the runtime's own JSON. Each turn
 * returns only the messages it added; the workflow journals those and hands
 * the whole list back for the next turn, so a runtime keeps no state between
 * turns, needs no durability of its own, and the journal grows linearly.
 */
import { Context, Schema } from "effect";
import type { Effect } from "effect";
import type { Toolkit } from "effect/ai";

import type { RepairToolkit } from "./tools";

/** What every repair conversation starts from. */
export interface Opening {
  /** Carry's instructions, sent as the system prompt. */
  readonly instructions: string;
  /** The gathered repair request, sent as the first user message. */
  readonly request: string;
}

export type RepairTools = Toolkit.Tools<typeof RepairToolkit>;

export interface TurnRequest {
  /**
   * Every message earlier turns added, in order; empty for the first turn,
   * which starts from `opening`.
   */
  readonly history: readonly Schema.Json[];
  readonly opening: Opening;
  /**
   * A user message to send before the model answers, such as a reminder that
   * only `finish` or `decline` ends the repair.
   */
  readonly reminder?: string;
  /** Carry's tools, bound to the patch's worktree. */
  readonly toolkit: Toolkit.WithHandler<RepairTools>;
}

/** A tool call the model made in the turn, as it made it. */
export interface ToolCall {
  readonly name: string;
  readonly params: unknown;
}

export interface TurnResponse {
  /**
   * The messages this turn added, the opening and reminder included, for the
   * next turn to resume from.
   */
  readonly messages: readonly Schema.Json[];
  /** The text of the model's response in this turn. */
  readonly text: string;
  /** The tool calls the model made in this turn, unknown tools included. */
  readonly toolCalls: readonly ToolCall[];
  /** The response stopped at the output limit rather than by choice. */
  readonly truncated: boolean;
  readonly usage?: { readonly input: number; readonly output: number };
}

const deterministicAgentPattern = new RegExp(
  [
    String.raw`\b(?:400|401|403|404|413|422)\b`,
    "invalid_request",
    "invalid_api_key",
    "invalid api key",
    "insufficient_quota",
    "authentication_error",
    "permission_error",
    "context_length",
    "maximum context length",
    "prompt is too long",
    "model_not_found",
    "not_found_error",
  ].join("|"),
  "iu",
);

/**
 * Whether an agent error is likely transient (rate limit, overload, network,
 * 5xx) rather than a deterministic request, auth, or context-limit error.
 */
export const isTransientAgentError = (reason: string) =>
  !deterministicAgentPattern.test(reason);

/**
 * The model could not complete the turn: the provider failed or the response
 * was malformed. Transient failures are retried and become outages;
 * deterministic failures are recorded as failed turns.
 */
export class AgentFailure extends Schema.TaggedError<AgentFailure>()(
  "AgentFailure",
  { reason: Schema.String, transient: Schema.Boolean },
) {}

export class RepairAgent extends Context.Service<
  RepairAgent,
  {
    /** Run one model turn, executing the model's tool calls. */
    readonly turn: (
      request: TurnRequest,
    ) => Effect.Effect<TurnResponse, AgentFailure>;
  }
>()("@carry/engine/RepairAgent") {}
