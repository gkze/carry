import type { Context, RuleOptionsSchema } from "@oxlint/plugins";
import { Schema } from "effect";

const defaultLineWidth = 80;

/**
 * Rule options shared by the width-dependent transforms. Oxlint validates the
 * JSON Schema before a rule runs; the Effect decoder then reads the same closed
 * shape. `test/line-width.unit.test.ts` keeps the two representations in
 * agreement.
 */
export const LineWidthOptions = Schema.Struct({
  lineWidth: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  ),
});

export const lineWidthJsonSchema = {
  $schema: "http://json-schema.org/draft-07/schema#",
  additionalProperties: false,
  properties: { lineWidth: { minimum: 1, type: "integer" } },
  type: "object",
} as const;

/* Pure schema decoding performs no synchronous I/O. */
// oxlint-disable-next-line node/no-sync
const decodeLineWidthOptions = Schema.decodeUnknownSync(LineWidthOptions, {
  onExcessProperty: "error",
});

export const getLineWidth = (options: Context["options"]) =>
  decodeLineWidthOptions(options[0] ?? {}).lineWidth ?? defaultLineWidth;

export const lineWidthSchema: RuleOptionsSchema = [lineWidthJsonSchema];
