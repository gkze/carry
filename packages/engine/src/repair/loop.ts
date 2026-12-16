/*
 * A repair as a sequence of journaled model turns. Each turn is its own
 * activity, so a resumed run replays recorded turns instead of calling the
 * model again, and continues from the last turn's snapshot and conversation.
 * The conversation is rebuilt from each turn's journaled messages, so the
 * journal grows with the conversation rather than with its square.
 */
import { Effect, Option, Ref } from "effect";
import { Activity } from "effect/workflow";

import { asGitFailure, RefreshError } from "#src/errors";
import { writeRepairLog } from "#src/report";
import type { RunContext } from "#src/run";

import { RepairAgent } from "./agent";
import { budgetStop, conversation } from "./budget";
import { opening } from "./prompt";
import { Turn } from "./state";
import type { NeedsRepair } from "./state";
import { repairTurn } from "./turn";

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
export const repair = (
  context: RunContext,
  needs: NeedsRepair,
  patch: RunContext["payload"]["config"]["patches"][number],
) =>
  Effect.gen(function* () {
    const policy = context.payload.config.repair;
    const agent = yield* Effect.serviceOption(RepairAgent);
    if (policy === undefined || Option.isNone(agent))
      return {
        _tag: "NotConfigured",
        why: "no repair is configured",
      } satisfies RepairOutcome;
    const prompt = yield* opening(needs.request);
    const recorded = yield* Ref.make<readonly Turn[]>([]);
    const turnNumbers = Array.from(
      { length: policy.maxTurns },
      (_, index) => index + 1,
    );
    const runTurns = Effect.reduce(
      turnNumbers,
      (): RepairOutcome | undefined => undefined,
      (outcome, number) =>
        outcome === undefined
          ? Effect.gen(function* () {
              const turns = yield* Ref.get(recorded);
              const previous = turns.at(-1);
              const { history, summary } = conversation(
                turns,
                policy.maxHistoryChars,
              );
              const reminder = [summary, previous?.reminder]
                .filter(Boolean)
                .join("\n");
              const turn = yield* Activity.make({
                error: RefreshError,
                execute: asGitFailure(
                  repairTurn(context, {
                    agent: agent.value,
                    history,
                    opening: prompt,
                    patch,
                    ...(reminder === "" ? {} : { reminder }),
                    snapshot: previous?.snapshot ?? needs.snapshot,
                  }),
                ),
                name: `repair/${patch.id}/${String(number)}`,
                success: Turn,
              });
              const stop = budgetStop(policy, [...turns, turn]);
              if (stop !== undefined && turn.state === "working") {
                const failed: Turn = { ...turn, note: stop, state: "failed" };
                yield* Ref.update(recorded, (list) => [...list, failed]);
                return { _tag: "Failed", turn: failed } satisfies RepairOutcome;
              }
              yield* Ref.update(recorded, (list) => [...list, turn]);
              switch (turn.state) {
                case "working": {
                  return;
                }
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
            })
          : Effect.succeed(outcome),
    ).pipe(
      Effect.flatMap((outcome) => {
        if (outcome !== undefined) return Effect.succeed(outcome);
        return Ref.get(recorded).pipe(
          Effect.map((turns): RepairOutcome => {
            const last = turns.at(-1);
            return last === undefined
              ? { _tag: "NotConfigured", why: "no repair turns were allowed" }
              : { _tag: "Exhausted", maxTurns: policy.maxTurns, turn: last };
          }),
        );
      }),
    );
    return yield* runTurns.pipe(
      Effect.ensuring(
        Ref.get(recorded).pipe(
          Effect.flatMap((turns) =>
            turns.length === 0
              ? Effect.void
              : writeRepairLog(context.payload, patch.id, turns),
          ),
        ),
      ),
    );
  });
