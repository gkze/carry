import { Schema } from "effect";

/** The largest signed 32-bit PID accepted by process.kill. */
const maxPid = 2_147_483_647;
const uuidVersion = 4;

export const Holder = Schema.String.check(Schema.isPattern(/^[1-9]\d*$/u)).pipe(
  Schema.decodeTo(Schema.NumberFromString),
  Schema.check(Schema.isLessThanOrEqualTo(maxPid)),
);

export const LockToken = Schema.TemplateLiteralParser([
  Holder,
  ":",
  Schema.String.check(Schema.isUUID(uuidVersion)),
]);
