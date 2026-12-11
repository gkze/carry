/*
 * One patch's journaled steps inside the refresh workflow: settle it, and if
 * its current revision fails, repair it one model turn at a time and conclude.
 * Each step is an activity, so a resumed run replays completed steps from the
 * journal and never calls the model for a turn it already recorded.
 */
import { Effect } from "effect";
import { Activity } from "effect/workflow";

import { Settlement } from "@carry/domain/settlement";

import type { BaseInput } from "./base";
import { conclude } from "./conclude";
import { RefreshError } from "./errors";
import { repair } from "./repair-loop";
import { asRefreshError } from "./run";
import type { RunContext } from "./run";
import { settle, Step } from "./settle";

/** Settle one patch, repairing it when its current revision fails. */
export const settlePatch = (context: RunContext, input: BaseInput) =>
  Effect.gen(function* () {
    const { patch } = input;
    const step = yield* Activity.make({
      error: RefreshError,
      execute: asRefreshError(settle(context, input)),
      name: `settle/${patch.id}`,
      success: Step,
    });
    if (step._tag === "Settled") return step.settlement;
    const outcome = yield* repair(context, step, patch);
    return yield* Activity.make({
      error: RefreshError,
      execute: asRefreshError(
        conclude(context, { needs: step, outcome, patch }),
      ),
      name: `conclude/${patch.id}`,
      success: Settlement,
    });
  });
