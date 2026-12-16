/*
 * Stage a consumer layout without any workspace scripts, Cargo sources,
 * or locally compiled binary beside the portable loader.
 */
import path from "node:path";

import { Effect, FileSystem } from "effect";

import { VerifyError } from "./errors";
import { nativeRelease } from "./npm-policy";
import { runStep } from "./process";

export const stageNative = (
  root: string,
  version: string,
  allTargets: boolean,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const source = path.join(root, "packages/es-git");
    const consumer = yield* fs.makeTempDirectoryScoped({
      prefix: "carry-native-",
    });
    const { loader, platforms } = nativeRelease(version);
    const host = (yield* fs.readFileString(
      path.join(source, "target.txt"),
    )).trim();
    const stage = (
      manifest: { readonly name: string },
      files: readonly string[],
      from: string,
    ) =>
      Effect.gen(function* () {
        const directory = path.join(consumer, "node_modules", manifest.name);
        yield* fs.makeDirectory(directory, { recursive: true });
        yield* Effect.all(
          [
            fs.writeFileString(
              path.join(directory, "package.json"),
              JSON.stringify(manifest, undefined, 2),
            ),
            ...["LICENSE", "LICENSE-napi"].map((file) =>
              fs.copyFile(path.join(source, file), path.join(directory, file)),
            ),
            ...files.map((file) =>
              fs.copyFile(path.join(from, file), path.join(directory, file)),
            ),
          ],
          { concurrency: "unbounded", discard: true },
        );
        return directory;
      });
    const bindings = yield* Effect.forEach(
      platforms.filter(({ target }) => allTargets || target === host),
      ({ manifest, target }) =>
        stage(
          manifest,
          ["native.node"],
          allTargets ? path.join(source, "artifacts", target) : source,
        ),
      { concurrency: 4 },
    );
    const entry = yield* stage(loader, ["index.cjs", "index.d.ts"], source);
    // Resolve the installed platform dependency with no local binary fallback.
    yield* runStep({
      args: [
        "--no-install",
        "-e",
        `const git = require("${loader.name}");` +
          "if (typeof git.Repository.prototype.graphDescendantOf !== " +
          '"function") process.exit(1);',
      ],
      cwd: consumer,
      label: "npm:load-native",
      program: "bun",
    });
    return [...bindings, entry];
  }).pipe(
    Effect.catchTag("PlatformError", (cause) =>
      Effect.fail(new VerifyError({ reason: cause.message })),
    ),
  );
