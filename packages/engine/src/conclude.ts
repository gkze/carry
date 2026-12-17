/*
 * The end of a repair: ship the adopted revision; propose it for review when
 * the patch is sensitive or the revision is out of scope; or hold the patch
 * with the reason the repair stopped. A repair that used all its turns is
 * still adopted when its worktree passes, and only held when it does not.
 */
import { Effect } from "effect";

import type { Patch } from "@carry/domain/config";
import type { Settlement } from "@carry/domain/settlement";

import { hold } from "./hold";
import type { RepairOutcome } from "./repair/loop";
import { describeFailure } from "./repair/state";
import type { NeedsRepair } from "./repair/state";
import { workspace } from "./run";
import type { RunContext } from "./run";

export interface Conclusion {
  readonly needs: NeedsRepair;
  readonly outcome: RepairOutcome;
  readonly patch: Patch;
}

export const conclude = (context: RunContext, input: Conclusion) =>
  Effect.gen(function* () {
    const { needs, outcome, patch } = input;
    const { worktree } = yield* workspace(
      context,
      `patch-${patch.id}`,
      context.capture.upstream,
    );
    const attempt = { base: needs.base, patch, source: needs.source, worktree };
    const reasonFor = (why: string) =>
      `${describeFailure(needs.failure)}; ${why}`;
    switch (outcome._tag) {
      case "NotConfigured": {
        return yield* hold(context, {
          attempt,
          reason: reasonFor(outcome.why),
        });
      }
      case "Declined": {
        return yield* hold(context, {
          attempt,
          reason: reasonFor(`the repair declined: ${outcome.turn.note}`),
        });
      }
      case "Failed": {
        return yield* hold(context, {
          attempt,
          reason: reasonFor(outcome.turn.note),
        });
      }
      case "Finished":
      case "Exhausted": {
        const { turn, adoption } = outcome;
        if (adoption._tag !== "Adopted") {
          const failure =
            adoption._tag === "Rejected"
              ? adoption.reason
              : `the repair fails: ${describeFailure(adoption)}`;
          return yield* hold(context, {
            attempt,
            reason: reasonFor(
              outcome._tag === "Exhausted"
                ? `the repair used all ${String(outcome.maxTurns)} turns ` +
                    `without finishing, and ${failure}`
                : failure,
            ),
          });
        }
        if (adoption.review !== undefined)
          return yield* hold(context, {
            attempt,
            proposal: adoption.commit,
            reason: `an adapted revision awaits review: ${adoption.review}`,
          });
        const adapted: Settlement = {
          _tag: "Adapted",
          commit: adoption.commit,
          patch: patch.id,
          source: needs.source,
          summary: turn.note,
        };
        return adapted;
      }
    }
  });
