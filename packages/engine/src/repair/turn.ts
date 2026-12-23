/*
 * One model turn of a repair, as a journaled step. A turn starts from the
 * previous turn's worktree snapshot and conversation, lets the agent runtime
 * run one model turn with Carry's tools, and ends by snapshotting the worktree
 * as a commit. Resuming a run replays completed turns from the journal without
 * calling the model again.
 *
 * `finish` submits a repair; `decline` ends it. A reply without tools or one
 * cut off at the output limit, continues with a reminder. A turn that exceeds
 * its time limit is recorded as failed. A provider that keeps failing after
 * the retries is an outage the journal does not record (see `outage.ts`), so
 * the run can be repeated once the provider recovers.
 */
import { Context, Duration, Effect, Option, Schedule, Schema } from "effect";

import { outage } from "#src/outage";
import { committer, GitFailure, keep, workspace } from "#src/run";
import type { RunContext } from "#src/run";
import type { Patch } from "@carry/domain/config";
import type { Sha } from "@carry/domain/identifiers";
import { snapshotMarkers, commitTree, reset, stage } from "@carry/git/worktree";
import type { Worktree } from "@carry/git/worktree";

import type { Opening, RepairAgent, TurnResponse } from "./agent";
import type { Turn } from "./state";
import {
  declineTool,
  finishTool,
  RepairToolkit,
  repairHandlers,
} from "./tools";
import { verificationPlan } from "./verification";

/** How long one model turn may take, in minutes, including its tool calls. */
const turnMinutes = 15;

export const turnTimeout = Duration.minutes(turnMinutes);

/** Retries of a transient model failure before the turn stops as an outage. */
export const transientRetries = 4;

/**
 * How far apart retries of a transient model call are: jittered exponential
 * backoff from 5 seconds up to a minute. A reference, so tests can shorten it.
 */
export const RepairRetries = Context.Reference<Schedule.Schedule<unknown>>(
  "@carry/engine/RepairRetries",
  {
    defaultValue: () =>
      Schedule.jittered(
        Schedule.min([
          Schedule.exponential("5 seconds"),
          Schedule.spaced("1 minute"),
        ]),
      ),
  },
);

export const finishReminder =
  "A reply without a tool call does not end the repair. Call finish with a " +
  "summary to submit the repair for verification, or call decline.";

export const truncatedReminder =
  "Your last reply was cut off at the output limit. Continue in smaller " +
  "steps, and call finish or decline when you are done.";

/** Record the worktree as a commit, so a later step can restore it exactly. */
export const snapshotWorktree = (
  context: RunContext,
  worktree: Worktree,
  parent: Sha,
) =>
  Effect.gen(function* () {
    const staged = yield* stage(worktree);
    if (staged._tag !== "Tree")
      return yield* new GitFailure({
        message: `cannot snapshot conflicted paths: ${staged.paths.join(", ")}`,
      });
    const { tree } = staged;
    const snapshot = yield* commitTree(worktree, {
      author: committer(context),
      committer: committer(context),
      message: "carry: repair snapshot\n",
      parent,
      tree,
    });
    yield* keep(worktree.repository, context.payload.run, snapshot);
    return snapshot;
  });

export interface TurnInput {
  readonly conflicts?: {
    readonly base: Sha;
    readonly paths: readonly string[];
  };
  readonly agent: RepairAgent["Service"];
  /** Every message earlier turns added. */
  readonly history: readonly Schema.Json[];
  readonly opening: Opening;
  readonly patch: Patch;
  /** Sent before the model answers, when the previous turn asked for it. */
  readonly reminder?: string;
  readonly snapshot: Sha;
}

const DeclineParams = Schema.Struct({ reason: Schema.String });
const FinishParams = Schema.Struct({ summary: Schema.String });

const decodeDecline = Schema.decodeUnknownOption(DeclineParams);
const decodeFinish = Schema.decodeUnknownOption(FinishParams);

/** What a turn's response means for the repair. */
export const finalState = (
  response: Pick<TurnResponse, "text" | "toolCalls" | "truncated">,
): Pick<Turn, "note" | "reminder" | "state"> => {
  const declined = response.toolCalls.find(({ name }) => name === declineTool);
  if (declined !== undefined)
    return {
      note: Option.match(decodeDecline(declined.params), {
        onNone: () => "no reason given",
        onSome: ({ reason }) => reason,
      }),
      state: "declined",
    };
  const finished = response.toolCalls.find(({ name }) => name === finishTool);
  if (finished !== undefined)
    return {
      note: Option.match(decodeFinish(finished.params), {
        onNone: () => response.text,
        onSome: ({ summary }) => summary,
      }),
      state: "finished",
    };
  if (response.truncated)
    return {
      note: response.text,
      reminder: truncatedReminder,
      state: "working",
    };
  if (response.toolCalls.length === 0)
    return { note: response.text, reminder: finishReminder, state: "working" };
  return { note: response.text, state: "working" };
};

class TurnTimedOut extends Schema.TaggedError<TurnTimedOut>()("TurnTimedOut", {
  reason: Schema.String,
}) {}

export const repairTurn = (context: RunContext, input: TurnInput) =>
  Effect.gen(function* () {
    const { worktree } = yield* workspace(
      context,
      `patch-${input.patch.id}`,
      context.capture.upstream,
    );
    const toolkit = yield* RepairToolkit.pipe(
      Effect.provide(
        repairHandlers({
          ...verificationPlan(input.patch),
          directory: worktree.directory,
          policy: context.payload.config.checks,
        }),
      ),
    );
    /*
     * Each attempt restores the snapshot first: a failed attempt may have run
     * tools that changed the worktree before the model call failed.
     */
    const attempt = reset(worktree, input.snapshot).pipe(
      Effect.andThen(
        input.agent
          .turn({
            history: input.history,
            opening: input.opening,
            ...(input.reminder === undefined
              ? {}
              : { reminder: input.reminder }),
            toolkit,
          })
          .pipe(
            Effect.timeoutOrElse({
              duration: turnTimeout,
              orElse: () =>
                Effect.fail(
                  new TurnTimedOut({
                    reason: `the turn exceeded ${Duration.format(turnTimeout)}`,
                  }),
                ),
            }),
          ),
      ),
    );
    const retries = yield* RepairRetries;
    const generated = yield* attempt.pipe(
      Effect.retry({
        schedule: retries,
        times: transientRetries,
        while: (error) => error._tag === "AgentFailure" && error.transient,
      }),
      Effect.map((response) => ({ _tag: "Answered" as const, response })),
      Effect.catchTag("TurnTimedOut", (failure) =>
        Effect.succeed({ _tag: "Failed" as const, reason: failure.reason }),
      ),
      Effect.catchTag("AgentFailure", (failure) =>
        failure.transient
          ? outage(`the model failed: ${failure.reason}`)
          : Effect.succeed({
              _tag: "Failed" as const,
              reason: `the model failed: ${failure.reason}`,
            }),
      ),
    );
    if (generated._tag === "Failed")
      return {
        messages: [],
        note: generated.reason,
        snapshot: input.snapshot,
        state: "failed",
      } satisfies Turn;
    const snapshot = yield* snapshotWorktree(context, worktree, input.snapshot);
    return {
      ...(input.conflicts === undefined
        ? {}
        : {
            remaining: yield* snapshotMarkers(
              worktree.repository,
              snapshot,
              input.conflicts,
            ),
          }),
      ...finalState(generated.response),
      messages: generated.response.messages,
      ...(generated.response.usage === undefined
        ? {}
        : { usage: generated.response.usage }),
      snapshot,
    } satisfies Turn;
  });
