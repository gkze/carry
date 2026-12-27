import { Schema } from "effect";

/** Exact extra-file edits an agent may make for one patch. */
export const JsonRepair = Schema.Union([
  Schema.Struct({
    keys: Schema.NonEmptyArray(Schema.NonEmptyString),
    kind: Schema.Literal("hex"),
    path: Schema.NonEmptyString,
  }),
  Schema.Struct({
    entry: Schema.Record(Schema.String, Schema.Unknown).check(
      Schema.makeFilter(Schema.is(Schema.JsonObject)),
    ),
    key: Schema.NonEmptyString,
    kind: Schema.Literal("insert"),
    path: Schema.NonEmptyString,
  }),
]);
export type JsonRepair = typeof JsonRepair.Type;
