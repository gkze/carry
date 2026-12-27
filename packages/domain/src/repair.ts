/*
 * What a repair agent is told about a failing patch. Carry gathers it
 * deterministically before the agent's first turn and states how complete each
 * source is, so the agent never mistakes an absent source for an empty one.
 */
import { Schema } from "effect";

import { Command } from "./config";
import { PatchId, Sha } from "./identifiers";
import { JsonRepair } from "./json-repair";

/**
 * `partial` means the source was read but bounded or filtered; `unavailable`
 * means no adapter could read it. Neither is evidence of absence.
 */
export const Coverage = Schema.Literals(["complete", "partial", "unavailable"]);
export type Coverage = typeof Coverage.Type;

export const ContextSource = Schema.Struct({
  coverage: Coverage,
  note: Schema.optionalKey(Schema.String),
});
export type ContextSource = typeof ContextSource.Type;

export const VerificationFailed = Schema.TaggedStruct("VerificationFailed", {
  command: Command,
  exitCode: Schema.Int,
  /** The command's combined output, truncated to its end. */
  output: Schema.String,
});

export const RepairFailure = Schema.Union([
  Schema.TaggedStruct("Conflict", { paths: Schema.Array(Schema.String) }),
  VerificationFailed,
]);
export type RepairFailure = typeof RepairFailure.Type;

export const UpstreamChange = Schema.Struct({
  commit: Sha,
  paths: Schema.Array(Schema.String),
  subject: Schema.String,
});
export type UpstreamChange = typeof UpstreamChange.Type;

export const RepairRequest = Schema.Struct({
  /** The candidate's base: upstream plus the patch's dependencies. */
  base: Sha,
  failure: RepairFailure,
  patch: Schema.Struct({
    description: Schema.optionalKey(Schema.String),
    id: PatchId,
    jsonRepairs: Schema.optionalKey(Schema.NonEmptyArray(JsonRepair)),
    sensitive: Schema.Boolean,
  }),
  source: Schema.Struct({
    commit: Sha,
    /** The revision's own change, truncated when it exceeds the bound. */
    diff: Schema.String,
    message: Schema.String,
  }),
  /** How complete each context source is; see {@link Coverage}. */
  sources: Schema.Struct({
    intent: ContextSource,
    patchDiff: ContextSource,
    priorRuns: ContextSource,
    upstreamDiscussions: ContextSource,
    upstreamHistory: ContextSource,
  }),
  upstream: Sha,
  /**
   * Upstream commits since the revision's own base that touch the paths the
   * revision changes, newest first.
   */
  upstreamChanges: Schema.Array(UpstreamChange),
  /** The checks the repaired candidate must pass. */
  verify: Schema.Array(Command),
});
export type RepairRequest = typeof RepairRequest.Type;
