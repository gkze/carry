/*
 * Every way a refresh or promotion can fail. Each is a schema so the workflow
 * journal can record it and a resumed run reports the same failure.
 */
import { Effect, Schema } from "effect";

import { Command } from "@carry/domain/config";
import { PatchId, Sha } from "@carry/domain/identifiers";
import { PlanError } from "@carry/domain/plan";
import { GitError } from "@carry/git/repository";

/** A patch branch that does not carry exactly its own patch commit. */
export class InvalidPatch extends Schema.TaggedError<InvalidPatch>()(
  "InvalidPatch",
  { patch: PatchId, reason: Schema.String },
) {}

/**
 * A patch that is not droppable and has no revision that can ship. `proposal`
 * names an adapted revision awaiting review, which the failure report shows.
 */
export class PatchBlocked extends Schema.TaggedError<PatchBlocked>()(
  "PatchBlocked",
  { patch: PatchId, proposal: Schema.optionalKey(Sha), reason: Schema.String },
) {}

/**
 * Two shipped patches conflict with each other. A patch that changes code
 * another patch introduces must declare it in `requires`.
 */
export class StackConflict extends Schema.TaggedError<StackConflict>()(
  "StackConflict",
  {
    patch: PatchId,
    paths: Schema.Array(Schema.String),
    while: Schema.Literals(["assembly", "base"]),
  },
) {}

/** The assembled stack failed a configured check. */
export class StackRejected extends Schema.TaggedError<StackRejected>()(
  "StackRejected",
  { command: Command, exitCode: Schema.Int, output: Schema.String },
) {}

/** The configured upstream branch does not exist. */
export class MissingUpstream extends Schema.TaggedError<MissingUpstream>()(
  "MissingUpstream",
  { branch: Schema.String, url: Schema.String },
) {}

/** Git itself failed; the workflow cannot decide what that means. */
export class GitFailure extends Schema.TaggedError<GitFailure>()("GitFailure", {
  message: Schema.String,
}) {}

export const RefreshError = Schema.Union([
  GitFailure,
  InvalidPatch,
  MissingUpstream,
  PatchBlocked,
  PlanError,
  StackConflict,
  StackRejected,
]);
export type RefreshError = typeof RefreshError.Type;

/** A manifest that does not describe a consistent stack for this plan. */
export class InvalidManifest extends Schema.TaggedError<InvalidManifest>()(
  "InvalidManifest",
  { reason: Schema.String },
) {
  public override get message() {
    return this.reason;
  }
}

/**
 * The published branch moved since the manifest's stack was computed, so
 * publishing it would discard someone else's update.
 */
export class ForkAdvanced extends Schema.TaggedError<ForkAdvanced>()(
  "ForkAdvanced",
  {
    /** Absent when the stack expected no published branch. */
    expected: Schema.optionalKey(Sha),
    /** Absent when the published branch no longer exists. */
    found: Schema.optionalKey(Sha),
  },
) {}

/**
 * The forge refused the promotion's ref updates. With an atomic transaction no
 * ref moved; with a checked one, the reason says which did.
 */
export class PromotionRejected extends Schema.TaggedError<PromotionRejected>()(
  "PromotionRejected",
  { reason: Schema.String },
) {
  public override get message() {
    return this.reason;
  }
}

/** The repair policy names a model the host cannot provide. */
export class ModelUnavailable extends Schema.TaggedError<ModelUnavailable>()(
  "ModelUnavailable",
  { reason: Schema.String },
) {
  public override get message() {
    return this.reason;
  }
}

/** A forge's API could not be reached or answered with an error. */
export class ForgeError extends Schema.TaggedError<ForgeError>()("ForgeError", {
  reason: Schema.String,
}) {
  public override get message() {
    return this.reason;
  }
}

/** A configuration or manifest file that is missing or malformed. */
export class InputError extends Schema.TaggedError<InputError>()("InputError", {
  path: Schema.String,
  reason: Schema.String,
}) {}

/**
 * Another Carry process holds the state directory, or a run identity is reused
 * under another configuration.
 */
export class StateConflict extends Schema.TaggedError<StateConflict>()(
  "StateConflict",
  { reason: Schema.String },
) {
  public override get message() {
    return this.reason;
  }
}

/**
 * The environment stopped a run: a network, a program, or a model provider was
 * unavailable. Nothing was recorded for the step it stopped, so repeating the
 * same run once the cause is fixed continues from there.
 */
export class RunInterrupted extends Schema.TaggedError<RunInterrupted>()(
  "RunInterrupted",
  { reason: Schema.String },
) {
  public override get message() {
    return this.reason;
  }
}

/** A patch-authoring command could not do what it was asked. */
export class AuthoringError extends Schema.TaggedError<AuthoringError>()(
  "AuthoringError",
  { reason: Schema.String },
) {
  public override get message() {
    return this.reason;
  }
}

/**
 * Translate low-level `GitError` failures into `GitFailure` at engine
 * boundaries.
 */
export const asGitFailure = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.catchIf(
      (error): error is Extract<E, GitError> => error instanceof GitError,
      (error) => Effect.fail(new GitFailure({ message: error.message })),
    ),
  );

/** Every expected failure a host can report. */
export type CarryError =
  | RefreshError
  | AuthoringError
  | ForgeError
  | ForkAdvanced
  | InputError
  | InvalidManifest
  | ModelUnavailable
  | PromotionRejected
  | RunInterrupted
  | StateConflict;

/** Enough of an object name to recognise it in a message. */
const abbreviation = 12;

const short = (sha: string | undefined) =>
  sha === undefined ? "nothing" : sha.slice(0, abbreviation);

/** One human-readable sentence for an expected failure. */
export const describeError = (error: CarryError): string => {
  switch (error._tag) {
    case "AuthoringError": {
      return error.reason;
    }
    case "ForgeError": {
      return `the forge failed: ${error.reason}`;
    }
    case "ForkAdvanced": {
      return (
        `the published branch is at ${short(error.found)}, not ` +
        `${short(error.expected)}; refresh again before promoting`
      );
    }
    case "GitFailure": {
      return error.message;
    }
    case "InputError": {
      return `${error.path}: ${error.reason}`;
    }
    case "InvalidManifest": {
      return `the manifest is inconsistent: ${error.reason}`;
    }
    case "InvalidPatch": {
      return `patch ${error.patch} is invalid: ${error.reason}`;
    }
    case "MissingUpstream": {
      return `upstream ${error.url} has no branch ${error.branch}`;
    }
    case "PatchBlocked": {
      return `patch ${error.patch} cannot ship: ${error.reason}${
        error.proposal === undefined
          ? ""
          : `; an adapted revision awaits review at ${error.proposal}`
      }`;
    }
    case "PlanError": {
      return `patch ${error.patch}: ${error.detail}`;
    }
    case "ModelUnavailable": {
      return `the repair model is unavailable: ${error.reason}`;
    }
    case "PromotionRejected": {
      return `the forge rejected the promotion: ${error.reason}`;
    }
    case "RunInterrupted": {
      return `the run stopped, and can be repeated: ${error.reason}`;
    }
    case "StateConflict": {
      return error.reason;
    }
    case "StackConflict": {
      return (
        `patch ${error.patch} conflicts during ${error.while} in ` +
        `${error.paths.join(", ")}; declare the patch it builds on in requires`
      );
    }
    case "StackRejected": {
      return (
        `the stack failed ${error.command.join(" ")} ` +
        `(exit ${String(error.exitCode)}):\n${error.output}`
      );
    }
  }
};

const carryErrorTags: Readonly<Record<CarryError["_tag"], true>> = {
  AuthoringError: true,
  ForgeError: true,
  ForkAdvanced: true,
  GitFailure: true,
  InputError: true,
  InvalidManifest: true,
  InvalidPatch: true,
  MissingUpstream: true,
  ModelUnavailable: true,
  PatchBlocked: true,
  PlanError: true,
  PromotionRejected: true,
  RunInterrupted: true,
  StackConflict: true,
  StackRejected: true,
  StateConflict: true,
};

/** Whether a failure is one Carry expects and can describe. */
export const isCarryError = <E>(error: E): error is Extract<E, CarryError> =>
  typeof error === "object" &&
  error !== null &&
  "_tag" in error &&
  typeof error._tag === "string" &&
  Object.hasOwn(carryErrorTags, error._tag);
