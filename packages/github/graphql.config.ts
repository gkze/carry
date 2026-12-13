import { defineConfig } from "@effect/graphql-generator/Config";

/* The generator loads the configuration from the module's default export. */
// oxlint-disable-next-line import/no-default-export
export default defineConfig({
  documents: ["graphql/operations.graphql"],
  scalars: {
    GitObjectID: "@carry/domain/identifiers#Sha",
    GitRefname: "effect/Schema#String",
  },
  schema: "node_modules/@octokit/graphql-schema/schema.graphql",
  shared: "graphql/shared.ts",
});
