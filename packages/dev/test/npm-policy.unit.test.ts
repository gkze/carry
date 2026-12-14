import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit, Schema } from "effect";

import {
  buildArgs,
  decodeManifest,
  deriveEntrypoints,
  deriveExternals,
  expectedVersionBanner,
  stampManifest,
} from "../src/npm-policy";
import type { PackageManifest } from "../src/npm-policy";

const VersionOnly = Schema.Struct({ version: Schema.String });

const sampleManifest: PackageManifest = {
  bin: { carry: "./dist/cli.js" },
  dependencies: {
    "@effect/ai-anthropic": "catalog:",
    "@effect/platform-bun": "catalog:",
    diff: "catalog:",
    effect: "catalog:",
    "es-git": "catalog:",
  },
  exports: {
    "./authoring": "./dist/authoring.js",
    "./config": "./dist/config.js",
    "./package.json": "./package.json",
    "./program": "./dist/program.js",
  },
  name: "@gkze/carry",
  optionalDependencies: {
    "@earendil-works/pi-agent-core": "catalog:",
    "@earendil-works/pi-ai": "catalog:",
  },
  version: "0.0.0",
};

await test("deriveEntrypoints collects bin and exports without package.json", () => {
  assert.deepEqual(deriveEntrypoints(sampleManifest), [
    "src/authoring.ts",
    "src/cli.ts",
    "src/config.ts",
    "src/program.ts",
  ]);
});

await test("deriveExternals collapses scoped packages to scope wildcards", () => {
  assert.deepEqual(deriveExternals(sampleManifest), [
    "@earendil-works/*",
    "@effect/*",
    "diff",
    "effect",
    "es-git",
  ]);
});

await test("buildArgs pairs every derived external with --external", () => {
  const args = buildArgs(sampleManifest);
  assert.equal(args[0], "build");
  assert.ok(args.includes("src/cli.ts"));
  assert.ok(args.includes("src/program.ts"));
  assert.ok(args.includes("--splitting"));
  assert.deepEqual(args.slice(args.indexOf("--external")), [
    "--external",
    "@earendil-works/*",
    "--external",
    "@effect/*",
    "--external",
    "diff",
    "--external",
    "effect",
    "--external",
    "es-git",
  ]);
});

await test("stampManifest updates version and preserves trailing newline", () => {
  const stamped = Effect.runSync(
    stampManifest(
      "packages/carry/package.json",
      '{"name":"@gkze/carry","version":"0.0.0"}\n',
      "1.2.3",
    ),
  );
  assert.ok(stamped.endsWith("\n"));
  assert.equal(
    Schema.decodeUnknownSync(VersionOnly)(JSON.parse(stamped)).version,
    "1.2.3",
  );
  assert.equal(expectedVersionBanner("1.2.3"), "carry v1.2.3");
  assert.ok(
    Exit.isFailure(
      Effect.runSyncExit(
        stampManifest("pkg.json", '{"version":"0.0.0"}', "v1.2.3"),
      ),
    ),
  );
  assert.ok(
    Exit.isFailure(
      Effect.runSyncExit(stampManifest("pkg.json", '{"version":"0.0.0"}', "")),
    ),
  );
});

await test("decodeManifest rejects invalid JSON and missing exports", () => {
  const invalidJson = Effect.runSyncExit(decodeManifest("pkg.json", "{"));
  assert.ok(Exit.isFailure(invalidJson));
  const missingExports = Effect.runSyncExit(
    decodeManifest("pkg.json", '{"name":"x","version":"1.0.0"}'),
  );
  assert.ok(Exit.isFailure(missingExports));
});
