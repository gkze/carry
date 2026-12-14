/*
 * The refresh workflow's two whole-run activities: capturing the run's inputs
 * and assembling the stack to publish. Each is journaled, so a resumed run
 * replays its result instead of repeating it.
 */
import { Activity } from "effect/workflow";

import type { Plan } from "@carry/domain/plan";
import { StackManifest } from "@carry/domain/settlement";
import type { Settlement } from "@carry/domain/settlement";

import { assemble } from "../assemble/assemble";
import { captureInputs } from "../capture/capture";
import { asGitFailure, RefreshError } from "../errors";
import { Capture } from "../run";
import type { RefreshPayload, RunContext } from "../run";

/** Capture the run's inputs as a journaled activity. */
export const captureActivity = (payload: RefreshPayload, planned: Plan) =>
  Activity.make({
    error: RefreshError,
    execute: asGitFailure(captureInputs(payload, planned)),
    name: "capture",
    success: Capture,
  });

/** Assemble the stack from the settlements as a journaled activity. */
export const assembleActivity = (
  context: RunContext,
  planned: Plan,
  settlements: readonly Settlement[],
) =>
  Activity.make({
    error: RefreshError,
    execute: asGitFailure(assemble(context, planned, settlements)),
    name: "assemble",
    success: StackManifest,
  });
