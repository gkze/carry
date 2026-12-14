import path from "node:path";
/*
 * Build, verify, stage, and publish the `@gkze/carry` npm package using Effect
 * filesystem and subprocess services.
 */
import { isDeepStrictEqual } from "node:util";

import { Effect, FileSystem, Redacted, Schema } from "effect";

import { graphqlCheckSpec } from "./check-plan";
import { InvalidManifest, VerifyError } from "./errors";
import {
  buildArgs,
  decodeManifest,
  expectedVersionBanner,
  stampManifest,
} from "./npm-policy";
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

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);

const verifyPackedSchemas = (root: string, pkgDir: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const consumer = yield* fs
        .makeTempDirectoryScoped({ prefix: "carry-npm-verify-" })
        .pipe(
          Effect.mapError(
            (cause) => new VerifyError({ reason: cause.message }),
          ),
        );
      const tarball = path.join(consumer, "carry.tgz");
      const unpacked = path.join(consumer, "node_modules/@gkze/carry");
      yield* fs
        .makeDirectory(unpacked, { recursive: true })
        .pipe(
          Effect.mapError(
            (cause) => new VerifyError({ reason: cause.message }),
          ),
        );
      yield* runStep({
        args: ["pm", "pack", "--filename", tarball],
        cwd: pkgDir,
        label: "npm:pack",
        program: "bun",
      });
      yield* runStep({
        args: ["-xzf", tarball, "--strip-components=1", "-C", unpacked],
        cwd: consumer,
        label: "npm:unpack",
        program: "tar",
      });
      const unpackedManifestPath = path.join(unpacked, "package.json");
      const unpackedRaw = yield* fs
        .readFileString(unpackedManifestPath)
        .pipe(
          Effect.mapError(
            (cause) => new VerifyError({ reason: cause.message }),
          ),
        );
      const unpackedManifest = yield* decodeManifest(
        unpackedManifestPath,
        unpackedRaw,
      );
      const imported: unknown = yield* Effect.tryPromise({
        catch: (cause) =>
          new VerifyError({
            reason: cause instanceof Error ? cause.message : String(cause),
          }),
        try: () => import(path.join(root, "packages/carry/src/schemas.ts")),
      });
      const sourceModule = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          schemas: Schema.Record(Schema.String, Schema.Unknown),
        }),
      )(imported).pipe(
        Effect.mapError((cause) => new VerifyError({ reason: cause.message })),
      );
      yield* Effect.forEach(
        Object.entries(sourceModule.schemas),
        ([name, expected]) =>
          Effect.gen(function* () {
            const exportKey = `./${name}.schema.json`;
            const target = unpackedManifest.exports[exportKey];
            if (target === undefined)
              return yield* new VerifyError({
                reason: `packed package.json is missing export "${exportKey}"`,
              });
            const file = path.resolve(unpacked, target);
            if (!file.startsWith(`${unpacked}${path.sep}`))
              return yield* new VerifyError({
                reason: `export "${exportKey}" resolves outside package root`,
              });
            const raw = yield* fs
              .readFileString(file)
              .pipe(
                Effect.mapError(
                  (cause) => new VerifyError({ reason: cause.message }),
                ),
              );
            const published = yield* decodeJson(raw).pipe(
              Effect.mapError(
                (cause) =>
                  new VerifyError({
                    reason: `invalid JSON in ${exportKey}: ${cause.message}`,
                  }),
              ),
            );
            if (!isDeepStrictEqual(published, expected))
              return yield* new VerifyError({
                reason: `published ${name}.schema.json does not match source`,
              });
          }),
        { concurrency: "unbounded", discard: true },
      );
    }),
  );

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
    yield* verifyPackedSchemas(root, pkgDir);
    const cliPath = path.join(pkgDir, "dist/cli.js");
    yield* captureStep({
      args: [cliPath, "--help"],
      cwd: root,
      label: "npm:cli-help",
      program: "bun",
    });
    if (options?.expectedVersion !== undefined) {
      const result = yield* captureStep({
        args: [cliPath, "--version"],
        cwd: root,
        label: "npm:cli-version",
        program: "bun",
      });
      const actual = result.stdout.trim();
      const expected = expectedVersionBanner(options.expectedVersion);
      if (actual !== expected)
        return yield* new VerifyError({
          reason: `expected "${expected}" from built CLI, got "${actual}"`,
        });
    }
    return manifest;
  });

/**
 * Copy `README.md` and `LICENSE`, stamp `version` in
 * `packages/carry/package.json`, and verify the built package and CLI version
 * banner.
 */
export const stageNpm = (root: string, version: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const pkgDir = packageDirectory(root);
    const file = manifestFile(root);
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
    const raw = yield* readManifestRaw(root);
    const stamped = yield* stampManifest(file, raw, version);
    yield* fs
      .writeFileString(file, stamped)
      .pipe(
        Effect.mapError(
          (cause) => new InvalidManifest({ path: file, reason: cause.message }),
        ),
      );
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
    yield* stageNpm(root, options.version);
    const pkgDir = packageDirectory(root);
    yield* runStep({
      args: [
        "publish",
        "--access",
        "public",
        ...(options.dryRun ? ["--dry-run"] : []),
      ],
      cwd: pkgDir,
      ...(options.token === undefined
        ? {}
        : { env: { NPM_CONFIG_TOKEN: Redacted.value(options.token) } }),
      label: options.dryRun ? "npm:publish-dry-run" : "npm:publish",
      program: "bun",
    });
  });
