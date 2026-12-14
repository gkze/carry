/*
 * Repository root discovery via the `.root` marker, avoiding hardcoded climbs.
 */
import path from "node:path";

import { Effect, FileSystem } from "effect";

import { RootNotFound } from "./errors";

/** Walk upward from `start` until a directory containing `.root` is found. */
export const findRoot = (start: string) => {
  const walk = (
    fs: FileSystem.FileSystem,
    current: string,
  ): Effect.Effect<string, RootNotFound> =>
    fs.exists(path.join(current, ".root")).pipe(
      Effect.orElseSucceed(() => false),
      Effect.flatMap((exists) => {
        if (exists) return Effect.succeed(current);
        const parent = path.dirname(current);
        return parent === current
          ? Effect.fail(new RootNotFound({ start }))
          : walk(fs, parent);
      }),
    );
  return FileSystem.FileSystem.use((fs) => walk(fs, path.resolve(start)));
};

/**
 * Resolve the working directory for check commands: prefer an explicit path,
 * else the enclosing `.root` repository, else `fallback` (for disposable hook
 * fixtures that have no `.root` marker).
 */
export const resolveCheckDirectory = (
  explicit: string | undefined,
  fallback: string,
) =>
  explicit === undefined
    ? findRoot(fallback).pipe(
        Effect.orElseSucceed(() => path.resolve(fallback)),
      )
    : Effect.succeed(path.resolve(explicit));
