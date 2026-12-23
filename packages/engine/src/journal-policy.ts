/*
 * Pure retention and recovery decisions for run journals and run identities:
 * how run markers encode storage mode, when a run recovers from the legacy
 * shared journal versus its own per-run database, and when pruned identities
 * are refused.
 */
import { Result, Schema } from "effect";

import { ConfigDigest } from "@carry/domain/identifiers";

export const JournalStorage = Schema.Literals(["legacy", "per-run"]);
export type JournalStorage = typeof JournalStorage.Type;

export const RunMarker = Schema.Struct({
  config: ConfigDigest,
  journal: JournalStorage,
  remote: Schema.optionalKey(Schema.String),
});
export type RunMarker = typeof RunMarker.Type;

const decodeRunMarkerJson = Schema.decodeUnknownResult(
  Schema.fromJsonString(RunMarker),
  { onExcessProperty: "error" },
);

/**
 * Parse a run's `config` marker. Legacy markers hold only the configuration
 * digest; current markers store JSON naming both digest and journal storage.
 */
export const parseRunMarker = (
  text: string,
): Result.Result<RunMarker, string> => {
  const trimmed = text.trim();
  if (trimmed.length === 0) return Result.fail("empty run marker");
  if (!trimmed.startsWith("{"))
    return Schema.is(ConfigDigest)(trimmed)
      ? Result.succeed({ config: trimmed, journal: "legacy" })
      : Result.fail("invalid configuration digest");
  const decoded = decodeRunMarkerJson(trimmed);
  return Result.isSuccess(decoded)
    ? Result.succeed(decoded.success)
    : Result.fail(decoded.failure.message);
};

/** Serialize a run marker atomically as one JSON line. */
export const formatRunMarker = (
  config: ConfigDigest,
  journal: JournalStorage,
  remote?: string,
) => {
  const marker: RunMarker = {
    config,
    journal,
    ...(remote === undefined ? {} : { remote }),
  };
  return `${JSON.stringify(marker)}\n`;
};

export interface ClaimDecisionInput {
  readonly config: ConfigDigest;
  readonly existing: RunMarker | "unmarked" | undefined;
  readonly remote?: string;
  readonly pruned: boolean;
  readonly run: string;
}

export type ClaimDecision =
  | { readonly _tag: "AlreadyClaimed" }
  | { readonly _tag: "Claim"; readonly marker: RunMarker }
  | { readonly _tag: "Refuse"; readonly reason: string };

/**
 * Decide whether `run` can be claimed under `config`. Pruned identities are
 * never reused; live runs remain bound to their original configuration and
 * marker format.
 */
export const evaluateClaim = (input: ClaimDecisionInput): ClaimDecision => {
  if (input.pruned)
    return {
      _tag: "Refuse",
      reason: `run ${input.run} was already pruned; choose a new run identity`,
    };
  if (input.existing === "unmarked")
    return {
      _tag: "Refuse",
      reason:
        `run ${input.run}: missing configuration marker for existing state; ` +
        "choose a new run identity",
    };
  if (input.existing !== undefined && input.existing.remote !== input.remote)
    return {
      _tag: "Refuse",
      reason: `run ${input.run} is bound to another journal`,
    };
  if (input.existing !== undefined)
    return input.existing.config === input.config
      ? { _tag: "AlreadyClaimed" }
      : {
          _tag: "Refuse",
          reason:
            `run ${input.run} already ran under another configuration; ` +
            "choose a new run identity",
        };
  return {
    _tag: "Claim",
    marker: {
      config: input.config,
      journal: "per-run",
      ...(input.remote === undefined ? {} : { remote: input.remote }),
    },
  };
};
