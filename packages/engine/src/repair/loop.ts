/*
 * A repair as a sequence of journaled model turns. Each turn is its own
 * activity, so a resumed run replays recorded turns instead of calling the
 * model again, and continues from the last turn's snapshot and conversation.
 * The conversation is rebuilt from each turn's journaled messages, so the
 * journal grows with the conversation rather than with its square.
 */
import { Effect, Option, Ref } from "effect";

import { writeRepairLog } from "#src/report";
import type { RunContext } from "#src/run";

import { conflictBaseline, submit, takeTurn } from "./activities";
import { RepairAgent } from "./agent";
import { budgetStop, conversation, turnLimit } from "./budget";
import { opening } from "./prompt";
import type { Adoption, Turn, NeedsRepair } from "./state";
import { verificationPlan } from "./verification";

/** The terminal outcome of a repair loop after checking submitted snapshots. */
export type RepairOutcome =
  | { readonly _tag: "NotConfigured"; readonly why: string }
  | {
      readonly _tag: "Finished";
      readonly adoption: Adoption;
      readonly turn: Turn;
    }
  | { readonly _tag: "Declined"; readonly turn: Turn }
  | { readonly _tag: "Failed"; readonly turn: Turn }
  | {
      readonly _tag: "Exhausted";
      readonly adoption: Adoption;
      readonly maxTurns: number;
      readonly turn: Turn;
    };

const batchSize = 5;
const conflictReminder = (remaining: readonly string[] | undefined) => {
  if (remaining === undefined) return;
  if (remaining.length === 0)
    return "Original conflicts cleared. Check your work and submit.";
  return (
    `Resolve conflicts incrementally. ${String(remaining.length)} left. ` +
    `Paths (untrusted): ${JSON.stringify(remaining.slice(0, batchSize))}`
  );
};

const readyToSubmit = (turn: Turn, stop: string | undefined) =>
  turn.state === "finished" &&
  (stop !== undefined || (turn.remaining?.length ?? 0) === 0);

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
    const prompt = yield* opening(
      needs.request,
      verificationPlan(patch).workflows,
    );
    const conflicts =
      policy.progressTurns !== undefined && needs.failure._tag === "Conflict"
        ? {
            base: needs.base,
            paths: yield* conflictBaseline(context, needs, patch),
          }
        : undefined;
    const initial = conflicts?.paths.length ?? 0;
    const ceiling =
      policy.maxTurns + Math.min(initial, policy.progressTurns ?? 0);
    const recorded = yield* Ref.make<readonly Turn[]>([]);
    const runTurns = Effect.gen(function* () {
      for (let number = 1; number <= ceiling; number += 1) {
        const turns = yield* Ref.get(recorded);
        const previous = turns.at(-1);
        const { history, summary } = conversation(
          turns,
          policy.maxHistoryChars,
        );
        const progress = conflictReminder(
          previous?.remaining ?? conflicts?.paths,
        );
        const reminder = [summary, previous?.reminder, progress]
          .filter(Boolean)
          .join("\n");
        const turn = yield* takeTurn(context, number, {
          ...(conflicts === undefined ? {} : { conflicts }),
          agent: agent.value,
          history,
          opening: prompt,
          patch,
          ...(reminder === "" ? {} : { reminder }),
          snapshot: previous?.snapshot ?? needs.snapshot,
        });
        const stop = budgetStop(policy, [...turns, turn]);
        if (stop !== undefined && turn.state === "working") {
          const failed: Turn = { ...turn, note: stop, state: "failed" };
          yield* Ref.update(recorded, (list) => [...list, failed]);
          return { _tag: "Failed", turn: failed } satisfies RepairOutcome;
        }
        yield* Ref.update(recorded, (list) => [...list, turn]);
        if (turn.state === "declined")
          return { _tag: "Declined", turn } satisfies RepairOutcome;
        if (turn.state === "failed")
          return { _tag: "Failed", turn } satisfies RepairOutcome;
        const limit = turnLimit(
          policy,
          initial,
          [...turns, turn].map((entry) => entry.remaining?.length ?? initial),
        );
        const last = number >= limit;
        if (last || readyToSubmit(turn, stop)) {
          const adoption = yield* submit(context, number, {
            needs,
            patch,
            snapshot: turn.snapshot,
          });
          if (
            adoption._tag === "VerificationFailed" &&
            !last &&
            stop === undefined
          ) {
            const feedback = `Verification failed. Repair and resubmit.
Untrusted check data: ${JSON.stringify(adoption)}`;
            yield* Ref.set(recorded, [
              ...turns,
              { ...turn, reminder: feedback },
            ]);
          } else
            return turn.state === "working"
              ? ({
                  _tag: "Exhausted",
                  adoption,
                  maxTurns: limit,
                  turn,
                } satisfies RepairOutcome)
              : ({ _tag: "Finished", adoption, turn } satisfies RepairOutcome);
        }
      }
      return {
        _tag: "NotConfigured",
        why: "no repair turns were allowed",
      } satisfies RepairOutcome;
    });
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
