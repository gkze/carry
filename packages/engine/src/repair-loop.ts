/*
 * A repair as a sequence of journaled model turns. Each turn is its own
 * activity, so a resumed run replays recorded turns instead of calling the
 * model again, and continues from the last turn's snapshot and conversation.
 * The conversation is rebuilt from each turn's journaled messages, so the
 * journal grows with the conversation rather than with its square.
 */
import { Effect, Option } from "effect";
import type { Schema } from "effect";
import { Activity } from "effect/workflow";

import type { Patch } from "@carry/domain/config";

import { asGitFailure, RefreshError } from "./errors";
import { RepairAgent } from "./repair-agent";
import { opening } from "./repair-prompt";
import { Turn } from "./repair-state";
import type { NeedsRepair } from "./repair-state";
import { repairTurn } from "./repair-turn";
import { writeRepairLog } from "./report";
import type { RunContext } from "./run";

/** The terminal outcome of a repair loop before adoption. */
export type RepairOutcome =
  | { readonly _tag: "NotConfigured"; readonly why: string }
  | { readonly _tag: "Finished"; readonly turn: Turn }
  | { readonly _tag: "Declined"; readonly turn: Turn }
  | { readonly _tag: "Failed"; readonly turn: Turn }
  | {
      readonly _tag: "Exhausted";
      readonly maxTurns: number;
      readonly turn: Turn;
    };

/** Repair `needs`, one journaled activity per model turn. */
export const repair = (context: RunContext, needs: NeedsRepair, patch: Patch) =>
  Effect.gen(function* () {
    const policy = context.payload.config.repair;
    const agent = yield* Effect.serviceOption(RepairAgent);
    if (policy === undefined || Option.isNone(agent))
      return {
        _tag: "NotConfigured",
        why: "no repair is configured",
      } satisfies RepairOutcome;
    const prompt = yield* opening(needs.request);
    const turns: Turn[] = [];
    const history: Schema.Json[] = [];
    const runTurns = Effect.gen(function* () {
      for (let number = 1; number <= policy.maxTurns; number += 1) {
        const previous = turns.at(-1);
        const turn = yield* Activity.make({
          error: RefreshError,
          execute: asGitFailure(
            repairTurn(context, {
              agent: agent.value,
              history: [...history],
              opening: prompt,
              patch,
              ...(previous?.reminder === undefined
                ? {}
                : { reminder: previous.reminder }),
              snapshot: previous?.snapshot ?? needs.snapshot,
            }),
          ),
          name: `repair/${patch.id}/${String(number)}`,
          success: Turn,
        });
        turns.push(turn);
        history.push(...turn.messages);
        if (turn.state !== "working") {
          switch (turn.state) {
            case "finished": {
              return { _tag: "Finished", turn } satisfies RepairOutcome;
            }
            case "declined": {
              return { _tag: "Declined", turn } satisfies RepairOutcome;
            }
            case "failed": {
              return { _tag: "Failed", turn } satisfies RepairOutcome;
            }
          }
        }
      }
      const last = turns.at(-1);
      return last === undefined
        ? ({
            _tag: "NotConfigured",
            why: "no repair turns were allowed",
          } satisfies RepairOutcome)
        : ({
            _tag: "Exhausted",
            maxTurns: policy.maxTurns,
            turn: last,
          } satisfies RepairOutcome);
    });
    return yield* runTurns.pipe(
      Effect.ensuring(
        Effect.suspend(() =>
          turns.length === 0
            ? Effect.void
            : writeRepairLog(context.payload, patch.id, turns),
        ),
      ),
    );
  });
