import { JsonSchema, Schema } from "effect";

import { CarryConfig, StackManifest } from "./config";

const document = (codec: Schema.Constraint): JsonSchema.JsonSchema => {
  const { schema, definitions } = JsonSchema.toDocumentDraft07(
    Schema.toJsonSchemaDocument(codec, { onExcessProperty: "error" }),
  );
  return {
    $schema: JsonSchema.META_SCHEMA_URI_DRAFT_07,
    ...schema,
    definitions,
  };
};

export const schemas = {
  config: document(CarryConfig),
  manifest: document(StackManifest),
};
