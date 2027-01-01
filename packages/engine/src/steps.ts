/*
 * What refresh steps share beyond the run context: how they replay (with the
 * configured regeneration rules), how they keep commits reachable, and how
 * they run checks through the content-keyed check cache.
 *
 * The check cache records that a command list passed on an exact commit.
 * Replay is deterministic, so an unchanged upstream and patch reproduce the
 * same commit, and a later run can skip checks that already passed on it. The
 * cache lives beside the journal and can be carried between CI runs; it only
 * ever skips a check, and promotion re-derives every commit it publishes, so a
 * stale or tampered cache can never change what ships.
 */
import { createHash } from "node:crypto";

import { Effect, FileSystem, Schema, Semaphore } from "effect";
import type { ChildProcessSpawner } from "effect/process";

import type { Command } from "@carry/domain/config";
import type { Sha } from "@carry/domain/identifiers";
import { restorePaths } from "@carry/git/worktree";

import { checkCachePath, writeFileAtomic, journalDirectory } from "./files";
import { rulesFor } from "./replay";
import type { ReplayEnvironment, Regenerator } from "./replay";
import { committer, keep } from "./run";
import type { RunContext } from "./run";
import { verify, verifyWorkflow } from "./verify";
import type { Verification } from "./verify";

type Spawner = ChildProcessSpawner.ChildProcessSpawner;

/** Regenerate conflicted paths with the configured rules, or give up. */
const regenerator =
  (context: RunContext): Regenerator<Spawner> =>
  (worktree, base, paths) =>
    Effect.gen(function* () {
      const rules = context.payload.config.regenerate;
      const matched = paths.map((file) => rulesFor(rules, file));
      if (matched.some((found) => found.length === 0)) return;
      yield* restorePaths(worktree, base, paths);
      const commands = [...new Set(matched.flat())].map(
        ({ command }) => command,
      );
      const result = yield* verify(
        context.payload.config.checks,
        worktree.directory,
        commands,
      );
      return result._tag === "Passed" ? paths : undefined;
    });

/**
 * How a refresh step replays: as Carry at the upstream time, keeping every
 * commit, and regenerating with the configured rules.
 */
export const refreshReplay = (
  context: RunContext,
  repository: Parameters<typeof keep>[0],
): ReplayEnvironment<Spawner> => ({
  committer: committer(context),
  keep: (commit) => keep(repository, context.payload.run, commit),
  regenerate: regenerator(context),
});

const CacheFile = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Literal(true)),
);

const cacheKey = (
  context: RunContext,
  commit: Sha,
  commands: readonly Command[],
) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        checks: context.payload.config.checks,
        commands,
        commit,
      }),
    )
    .digest("hex");

const readCache = (file: string) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(file)).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(CacheFile)),
    Effect.orElseSucceed((): typeof CacheFile.Type => ({})),
  );

// Concurrent checks must merge their updates to the shared cache file.
const cacheLock = Semaphore.makeUnsafe(1);
const recordPass = (file: string, key: string) =>
  readCache(file).pipe(
    Effect.flatMap((cache) =>
      Schema.encodeEffect(CacheFile)({ ...cache, [key]: true }),
    ),
    Effect.flatMap((encoded) => writeFileAtomic(file, encoded)),
    cacheLock.withPermits(1),
    Effect.tapError((error) =>
      Effect.logWarning(
        `could not update check cache ${file}: ${error.message}`,
      ),
    ),
    Effect.ignore,
  );

/** Commands to run on a commit checked out in a directory. */
export interface Checking {
  readonly workflows?: readonly string[] | undefined;
  readonly commands: readonly Command[];
  readonly commit: Sha;
  readonly directory: string;
}

/**
 * Run `commands` on `commit`, checked out at `directory`, unless they already
 * passed on exactly that commit. Passing results are recorded.
 */
const localChecks = (
  context: RunContext,
  { commands, commit, directory }: Checking,
) =>
  Effect.gen(function* () {
    if (commands.length === 0) return { _tag: "Passed" } satisfies Verification;
    const file = checkCachePath(context.payload.state);
    const key = cacheKey(context, commit, commands);
    if ((yield* readCache(file))[key] === true)
      return { _tag: "Passed" } satisfies Verification;
    const result = yield* verify(
      context.payload.config.checks,
      directory,
      commands,
    );
    if (result._tag === "Passed") yield* recordPass(file, key);
    return result;
  });

/** Remote checks belong to one journal, never the shared cache. */
export const checked = (context: RunContext, input: Checking) =>
  Effect.gen(function* () {
    const local = yield* localChecks(context, input);
    if (local._tag === "Failed" || input.workflows === undefined) return local;

    const { repository, state, run, config } = context.payload;
    return yield* Effect.reduce(
      [...new Set(input.workflows)],
      (): Verification => local,
      (current, file) =>
        current._tag === "Failed"
          ? Effect.succeed(current)
          : verifyWorkflow({
              commit: input.commit,
              file,
              forkRemote: config.fork.remote,
              journal: journalDirectory(state, run),
              repository,
              timeoutMinutes: config.checks.timeoutMinutes,
              upstreamUrl: config.upstream.url,
            }),
    );
  });
