import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { Effect, FileSystem, Schema } from "effect";

import { VerifyError } from "./errors";
import { bindingName, decodeManifest } from "./npm-policy";
import { runStep } from "./process";

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);

export const unpackVerified = (root: string, pkgDir: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const consumer = yield* fs
      .makeTempDirectoryScoped({ directory: pkgDir, prefix: ".carry-pack-" })
      .pipe(
        Effect.mapError((cause) => new VerifyError({ reason: cause.message })),
      );
    const tarball = path.join(consumer, "carry.tgz");
    const unpacked = path.join(consumer, "node_modules/@gkze/carry");
    yield* fs
      .makeDirectory(unpacked, { recursive: true })
      .pipe(
        Effect.mapError((cause) => new VerifyError({ reason: cause.message })),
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
        Effect.mapError((cause) => new VerifyError({ reason: cause.message })),
      );
    const unpackedManifest = yield* decodeManifest(
      unpackedManifestPath,
      unpackedRaw,
    );
    if (
      unpackedManifest.dependencies?.[bindingName] !== unpackedManifest.version
    )
      return yield* new VerifyError({
        reason: "packed binding must match the Carry release version",
      });
    const imported: unknown = yield* Effect.tryPromise({
      catch: (cause) =>
        new VerifyError({
          reason: cause instanceof Error ? cause.message : String(cause),
        }),
      try: () => import(path.join(root, "packages/carry/src/schemas.ts")),
    });
    const sourceModule = yield* Schema.decodeUnknownEffect(
      Schema.Struct({ schemas: Schema.Record(Schema.String, Schema.Unknown) }),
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
    return unpacked;
  });
