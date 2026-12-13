import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";

import { StripPath } from "@carry/domain/config";

import { schemas } from "../src/schemas";

await test("editor schemas describe strict wire objects before defaults", () => {
  assert.partialDeepStrictEqual(schemas.manifest, {
    additionalProperties: false,
  });
  assert.partialDeepStrictEqual(schemas.config, {
    additionalProperties: false,
    properties: {
      repair: {
        additionalProperties: false,
        properties: { model: { type: "string" } },
      },
    },
  });
  assert.deepEqual(schemas.config["required"], [
    "fork",
    "patches",
    "upstream",
    "version",
  ]);
});

await test("editor and runtime agree on relative strip paths", () => {
  const paths = Schema.Struct({
    items: Schema.Struct({ pattern: Schema.String }),
  });
  const config = Schema.Struct({ properties: Schema.Struct({ strip: paths }) });
  const { properties } = Schema.decodeUnknownSync(config)(schemas.config);
  const pattern = new RegExp(properties.strip.items.pattern, "u");
  for (const [path, valid] of [
    ["src/assets", true],
    [".github/workflows", true],
    ["../outside", false],
    [".GIT/config", false],
    ["nested/.Git", false],
    ["/absolute", false],
  ] as const) {
    assert.equal(pattern.test(path), valid, path);
    assert.equal(Schema.is(StripPath)(path), valid, path);
  }
});
