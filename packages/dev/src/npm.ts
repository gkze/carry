import path from "node:path";

import { Effect, FileSystem, Redacted } from "effect";

import { graphqlCheckSpec } from "./check-plan";
import { InvalidManifest, VerifyError } from "./errors";
import { stageNative } from "./native-npm";
import {
  buildArgs,
  decodeManifest,
  expectedVersionBanner,
  stampManifest,
} from "./npm-policy";
import { unpackVerified } from "./packed";
import { captureStep, runStep } from "./process";

const packageDirectory = (root: string) => path.join(root, "packages/carry");
const manifestFile = (root: string) =>
  path.join(packageDirectory(root), "package.json");

const readManifestRaw = (root: string) => {
  const file = manifestFile(root);
  return FileSystem.FileSystem.use((fs) => fs.readFileString(file)).pipe(
    Effect.mapError(
      (cause) => new InvalidManifest({ path: file, reason: cause.message }),
    ),
  );
};

/** Clean `packages/carry/dist` and bundle `@gkze/carry` from its manifest. */
export const buildNpm = (
  root: string,
  options?: { readonly skipGraphql?: boolean },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const pkgDir = packageDirectory(root);
    if (options?.skipGraphql !== true) yield* runStep(graphqlCheckSpec(root));
    const raw = yield* readManifestRaw(root);
    const manifest = yield* decodeManifest(manifestFile(root), raw);
    yield* fs
      .remove(path.join(pkgDir, "dist"), { force: true, recursive: true })
      .pipe(
        Effect.mapError(
          (cause) =>
            new InvalidManifest({
              path: path.join(pkgDir, "dist"),
              reason: cause.message,
            }),
        ),
      );
    yield* runStep({
      args: buildArgs(manifest),
      cwd: pkgDir,
      label: "npm:build",
      program: "bun",
    });
    yield* runStep({
      args: ["src/build-schemas.ts"],
      cwd: pkgDir,
      label: "npm:build-schemas",
      program: "bun",
    });
    return manifest;
  });

const verifyCli = (root: string, pkgDir: string, version?: string) =>
  Effect.gen(function* () {
    const cliPath = path.join(pkgDir, "dist/cli.js");
    yield* captureStep({
      args: [cliPath, "--help"],
      cwd: root,
      label: "npm:cli-help",
      program: "bun",
    });
    if (version !== undefined) {
      const result = yield* captureStep({
        args: [cliPath, "--version"],
        cwd: root,
        label: "npm:cli-version",
        program: "bun",
      });
      const actual = result.stdout.trim();
      const expected = expectedVersionBanner(version);
      if (actual !== expected)
        return yield* new VerifyError({
          reason: `expected "${expected}" from built CLI, got "${actual}"`,
        });
    }
  });

/**
 * Build `@gkze/carry`, pack and verify its published schemas, and smoke-test
 * the built CLI (`--help`, plus `--version` when `expectedVersion` is given).
 */
export const verifyNpm = (
  root: string,
  options?: {
    readonly expectedVersion?: string;
    readonly skipGraphql?: boolean;
  },
) =>
  Effect.gen(function* () {
    const pkgDir = packageDirectory(root);
    const manifest = yield* buildNpm(root, options);
    yield* Effect.scoped(unpackVerified(root, pkgDir));
    yield* Effect.scoped(stageNative(root, manifest.version, false));
    yield* verifyCli(root, pkgDir, options?.expectedVersion);
    return manifest;
  });

/** Stamp Carry and its binding together and include the release documents. */
const stampDirectory = (root: string, pkgDir: string, version: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = path.join(pkgDir, "package.json");
    const raw = yield* fs
      .readFileString(file)
      .pipe(
        Effect.mapError(
          (cause) => new InvalidManifest({ path: file, reason: cause.message }),
        ),
      );
    const stamped = yield* stampManifest(file, raw, version);
    yield* Effect.forEach(
      ["README.md", "LICENSE"] as const,
      (doc) =>
        fs
          .copyFile(path.join(root, doc), path.join(pkgDir, doc))
          .pipe(
            Effect.mapError(
              (cause) =>
                new InvalidManifest({
                  path: path.join(pkgDir, doc),
                  reason: cause.message,
                }),
            ),
          ),
      { concurrency: "unbounded", discard: true },
    );

    yield* fs
      .writeFileString(file, stamped)
      .pipe(
        Effect.mapError(
          (cause) => new InvalidManifest({ path: file, reason: cause.message }),
        ),
      );
  });

/** Explicit staging leaves a versioned workspace for local inspection. */
export const stageNpm = (root: string, version: string) =>
  Effect.gen(function* () {
    yield* stampDirectory(root, packageDirectory(root), version);
    return yield* verifyNpm(root, { expectedVersion: version });
  });

/** Stage, verify, and publish `@gkze/carry` to npm. */
export const publishNpm = (
  root: string,
  options: {
    readonly dryRun: boolean;
    readonly token?: Redacted.Redacted;
    readonly version: string;
  },
) =>
  Effect.gen(function* () {
    // Pack first so Bun resolves workspace and catalog dependencies.
    yield* buildNpm(root);
    const pkgDir = yield* unpackVerified(root, packageDirectory(root));
    yield* stampDirectory(root, pkgDir, options.version);
    yield* verifyCli(root, pkgDir, options.version);
    const native = yield* stageNative(root, options.version, !options.dryRun);
    // Bun requires an auth value even for dry runs. Keep real tokens out.
    const token = options.dryRun ? Redacted.make("dry-run") : options.token;
    // Publish platforms before their loader and the loader before Carry.
    yield* Effect.forEach(
      [...native, pkgDir],
      (cwd) =>
        runStep({
          args: [
            "publish",
            ...(cwd === pkgDir ? [] : ["--tolerate-republish"]),
            "--access",
            "public",
            ...(options.dryRun ? ["--dry-run"] : []),
          ],
          cwd,
          ...(token === undefined
            ? {}
            : { env: { NPM_CONFIG_TOKEN: Redacted.value(token) } }),
          label: options.dryRun ? "npm:publish-dry-run" : "npm:publish",
          program: "bun",
        }),
      { discard: true },
    );
  }).pipe(Effect.scoped);
