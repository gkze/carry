import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit, Schema } from "effect";

import {
  buildArgs,
  decodeManifest,
  deriveEntrypoints,
  deriveExternals,
  expectedVersionBanner,
  nativeRelease,
  stampManifest,
} from "@carry/dev/npm-policy";
import type { PackageManifest } from "@carry/dev/npm-policy";

const VersionOnly = Schema.Struct({ version: Schema.String });

const sampleManifest: PackageManifest = {
  bin: { carry: "./dist/cli.js" },
  dependencies: {
    "@effect/ai-anthropic": "catalog:",
    "@effect/platform-bun": "catalog:",
    "@gkze/carry-es-git": "workspace:*",
    diff: "catalog:",
    effect: "catalog:",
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
    "@gkze/*",
    "diff",
    "effect",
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
    "@gkze/*",
    "--external",
    "diff",
    "--external",
    "effect",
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

await test("release manifests pin the loader and native packages to Carry", () => {
  const version = "2.1.3";
  const stamped = Effect.runSync(
    stampManifest("pkg.json", JSON.stringify(sampleManifest), version),
  );
  const manifest = Effect.runSync(decodeManifest("pkg.json", stamped));
  assert.equal(manifest.dependencies?.["@gkze/carry-es-git"], version);
  assert.equal(manifest.dependencies["diff"], "catalog:");
  const { loader, platforms } = nativeRelease(version);
  assert.equal(loader.name, "@gkze/carry-es-git");
  assert.equal(loader.version, version);
  assert.equal(
    Object.keys(loader.optionalDependencies).length,
    platforms.length,
  );
  for (const { manifest: binding, target } of platforms) {
    assert.equal(loader.optionalDependencies[binding.name], version);
    assert.equal(binding.version, version);
    assert.equal(binding.name, `${loader.name}-${target}`);
    assert.equal(binding.main, "native.node");
  }
});

await test("Linux bindings distinguish glibc and musl on each CPU", () => {
  const { platforms } = nativeRelease("1.0.0");
  for (const cpu of ["x64", "arm64"]) {
    const linux = platforms.filter(
      ({ manifest }) => manifest.os[0] === "linux" && manifest.cpu[0] === cpu,
    );
    assert.deepEqual(
      new Set(linux.map(({ manifest }) => manifest.libc?.[0])),
      new Set(["glibc", "musl"]),
    );
  }
});

await test("stamping uses exactly the same stable versions as release tags", () => {
  for (const version of ["01.2.3", "1.02.3", "1.2.03"])
    assert.ok(
      Exit.isFailure(
        Effect.runSyncExit(stampManifest("package.json", "{}", version)),
      ),
    );
});
