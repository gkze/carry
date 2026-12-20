/*
 * The action's inputs, decoded once from the step environment. The composite
 * action passes every input, using an empty string for "not given", so empty
 * values are absent before decoding.
 */
import { Effect, Schema, SchemaGetter } from "effect";

import { RunId } from "@carry/domain/identifiers";

const Shared = {
  CARRY_CONFIG: Schema.NonEmptyString,
  CARRY_REPOSITORY: Schema.NonEmptyString,
  CARRY_STATE: Schema.optionalKey(Schema.NonEmptyString),
  /**
   * Reads private remotes during refresh; also moves refs during promotion.
   * Never logged or journaled.
   */
  CARRY_TOKEN: Schema.optionalKey(
    Schema.RedactedFromValue(Schema.NonEmptyString),
  ),
  GITHUB_OUTPUT: Schema.NonEmptyString,
  GITHUB_STEP_SUMMARY: Schema.NonEmptyString,
};

export const RefreshInputs = Schema.Struct({
  ...Shared,
  CARRY_COMMAND: Schema.Literal("refresh"),
  CARRY_MANIFEST: Schema.optionalKey(Schema.NonEmptyString),
  CARRY_RUN: RunId,
});

const BooleanFlag = Schema.Literals(["true", "false"]).pipe(
  Schema.decodeTo(Schema.Boolean, {
    decode: SchemaGetter.transform((value) => value === "true"),
    encode: SchemaGetter.transform((value) => (value ? "true" : "false")),
  }),
);

export const PromoteInputs = Schema.Struct({
  ...Shared,
  CARRY_COMMAND: Schema.Literal("promote"),
  CARRY_MANIFEST: Schema.NonEmptyString,
  /**
   * Refuse a non-atomic promotion. On by default: an Action promotes a GitHub
   * fork, where the atomic transaction is always available with a token.
   */
  CARRY_REQUIRE_ATOMIC: BooleanFlag.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("true" as const)),
  ),
  /** The transfer repository a refresh in another job wrote. */
  CARRY_TRANSFER: Schema.optionalKey(Schema.NonEmptyString),
  GITHUB_GRAPHQL_URL: Schema.NonEmptyString,
  GITHUB_SERVER_URL: Schema.NonEmptyString,
});

export const Inputs = Schema.Union([RefreshInputs, PromoteInputs]);
export type Inputs = typeof Inputs.Type;

/**
 * Decode the step environment; an unset or empty variable is absent. The run
 * defaults to the workflow run and its attempt, so each attempt is a new Carry
 * run. A journal resumes only in the checkout that wrote it.
 */
export const decodeInputs = (
  environment: Readonly<Record<string, string | undefined>>,
) => {
  const given = Object.fromEntries(
    Object.entries(environment).filter(
      ([, value]) => value !== undefined && value !== "",
    ),
  );
  const { GITHUB_RUN_ATTEMPT: attempt, GITHUB_RUN_ID: id } = given;
  const run =
    given["CARRY_RUN"] ??
    (id === undefined || attempt === undefined
      ? undefined
      : `${id}-${attempt}`);
  return Schema.decodeUnknownEffect(Inputs)(
    run === undefined ? given : { ...given, CARRY_RUN: run },
  ).pipe(Effect.mapError((cause) => cause.message));
};
