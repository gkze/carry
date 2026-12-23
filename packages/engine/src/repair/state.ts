/*
 * What the workflow journals about a repair between its steps: the failed
 * patch waiting for repair, and each model turn. Both name worktree states by
 * snapshot commits, so any step can restore them exactly.
 */
import { Schema } from "effect";

import { Sha } from "@carry/domain/identifiers";
import {
  RepairFailure,
  RepairRequest,
  VerificationFailed,
} from "@carry/domain/repair";

/** A patch whose current revision failed, waiting for a repair. */
export const NeedsRepair = Schema.TaggedStruct("NeedsRepair", {
  base: Sha,
  failure: RepairFailure,
  request: RepairRequest,
  /** The failed worktree, conflict markers included, as a commit on `base`. */
  snapshot: Sha,
  source: Sha,
});
export type NeedsRepair = typeof NeedsRepair.Type;

/** A submission's verdict, journaled before another model turn. */
export const Adoption = Schema.Union([
  Schema.TaggedStruct("Adopted", {
    commit: Sha,
    review: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("Rejected", { reason: Schema.String }),
  VerificationFailed,
]);
export type Adoption = typeof Adoption.Type;

/** A finished turn submits its snapshot for verification. */
export const TurnState = Schema.Literals([
  "working",
  "finished",
  "declined",
  "failed",
]);

export const Turn = Schema.Struct({
  /**
   * The messages this turn added to the conversation, in the agent runtime's
   * own format; empty when the turn failed before the model answered. The
   * conversation is every earlier turn's messages in order.
   */
  messages: Schema.Array(Schema.Json),
  /** The model's summary, decline reason, final text, or failure. */
  note: Schema.String,
  /** Original conflict paths still marked in this snapshot. */
  remaining: Schema.optionalKey(Schema.Array(Schema.String)),
  /** A message for the next turn to send before the model answers. */
  reminder: Schema.optionalKey(Schema.String),
  /** The worktree after this turn, as a commit on the previous snapshot. */
  snapshot: Sha,
  state: TurnState,
  usage: Schema.optionalKey(
    Schema.Struct({
      input: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      output: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    }),
  ),
});
export type Turn = typeof Turn.Type;

/** A failure in one phrase, to prefix a hold's reason with. */
export const describeFailure = (failure: RepairFailure) =>
  failure._tag === "Conflict"
    ? `conflicts in ${failure.paths.join(", ")}`
    : `${failure.command.join(" ")} exited ${String(failure.exitCode)}`;
