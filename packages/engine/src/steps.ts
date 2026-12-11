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
import path from "node:path";

import { Effect, FileSystem, Schema } from "effect";
import type { ChildProcessSpawner } from "effect/process";

import type { Command } from "@carry/domain/config";
import type { Sha } from "@carry/domain/identifiers";
import { restorePaths } from "@carry/git/worktree";

import { rulesFor } from "./replay";
import type { ReplayEnvironment, Regenerator } from "./replay";
import { committer, keep } from "./run";
import type { RunContext } from "./run";
import { cannotRun, runCommand, verify } from "./verify";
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
      for (const command of commands) {
        const outcome = yield* runCommand(
          context.payload.config.checks,
          worktree.directory,
          command,
        );
        if (outcome._tag === "Unrunnable") return yield* cannotRun(outcome);
        if (outcome.exitCode !== 0) return;
      }
      return paths;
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

const CacheFile = Schema.Record(Schema.String, Schema.Literal(true));

const cachePath = (context: RunContext) =>
  path.join(context.payload.state, "cache", "checks.json");

const cacheKey = (
  context: RunContext,
  commit: Sha,
  commands: readonly Command[],
) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        commands,
        commit,
        environment: context.payload.config.checks.environment,
      }),
    )
    .digest("hex");

const readCache = (file: string) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(file)).pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(Schema.fromJsonString(CacheFile)),
    ),
    Effect.orElseSucceed((): Readonly<Record<string, true>> => ({})),
  );

const recordPass = (file: string, key: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const cache = yield* readCache(file);
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    const temporary = `${file}.${String(process.pid)}.tmp`;
    yield* fs.writeFileString(
      temporary,
      JSON.stringify({ ...cache, [key]: true }),
    );
    yield* fs.rename(temporary, file);
  }).pipe(Effect.ignore);

/** Commands to run on a commit checked out in a directory. */
export interface Checking {
  readonly commands: readonly Command[];
  readonly commit: Sha;
  readonly directory: string;
}

/**
 * Run `commands` on `commit`, checked out at `directory`, unless they already
 * passed on exactly that commit. Passing results are recorded.
 */
export const checked = (
  context: RunContext,
  { commands, commit, directory }: Checking,
) =>
  Effect.gen(function* () {
    if (commands.length === 0) return { _tag: "Passed" } satisfies Verification;
    const file = cachePath(context);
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
