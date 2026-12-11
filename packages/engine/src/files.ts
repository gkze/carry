/*
 * Carry's files: a fork's configuration and a refresh's manifest, both decoded
 * strictly when read, and where a run keeps its journal and worktrees. The
 * default state directory lives inside the repository's Git directory, which
 * no worktree status reports.
 */
import { randomUUID } from "node:crypto";
import path from "node:path";

import { Effect, FileSystem, Result, Schema } from "effect";

import { decodeConfig } from "@carry/domain/config";
import type { CarryConfig } from "@carry/domain/config";
import type { RunId } from "@carry/domain/identifiers";
import { plan } from "@carry/domain/plan";
import type { Plan } from "@carry/domain/plan";
import { StackManifest } from "@carry/domain/settlement";
import type { StackManifest as Manifest } from "@carry/domain/settlement";
import { attempt, open } from "@carry/git/repository";

import { InputError } from "./errors";

/** Where a fork keeps its Carry configuration, relative to its checkout. */
export const defaultConfigPath = ".carry/config.json";

export interface Loaded {
  readonly config: CarryConfig;
  readonly plan: Plan;
}

const readText = (file: string) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(file)).pipe(
    Effect.mapError(
      (cause) => new InputError({ path: file, reason: cause.message }),
    ),
  );

/** Read, decode, and plan a configuration file. */
export const loadConfig = (file: string) =>
  Effect.gen(function* () {
    const config = yield* decodeConfig(yield* readText(file)).pipe(
      Effect.mapError(
        (cause) => new InputError({ path: file, reason: cause.message }),
      ),
    );
    const planned = plan(config.patches);
    if (Result.isFailure(planned))
      return yield* new InputError({
        path: file,
        reason: `${planned.failure.patch}: ${planned.failure.detail}`,
      });
    return { config, plan: planned.success } satisfies Loaded;
  });

const decodeManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(StackManifest),
  { onExcessProperty: "error" },
);

/** Read and decode a manifest a refresh wrote. */
export const loadManifest = (file: string) =>
  Effect.gen(function* () {
    const text = yield* readText(file);
    return yield* decodeManifest(text).pipe(
      Effect.mapError(
        (cause) => new InputError({ path: file, reason: cause.message }),
      ),
    );
  });

const encodeManifest = Schema.encodeEffect(StackManifest);

/** Write a manifest as indented JSON atomically, creating its directory. */
export const writeManifest = (file: string, manifest: Manifest) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const encoded = yield* encodeManifest(manifest).pipe(Effect.orDie);
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    const temp = `${file}.${randomUUID()}.tmp`;
    yield* fs.writeFileString(
      temp,
      `${JSON.stringify(encoded, undefined, 2)}\n`,
    );
    yield* fs.rename(temp, file);
  });

/** The state directory: explicit, or `carry/` in the Git directory. */
export const stateDirectory = (repository: string, explicit?: string) =>
  explicit === undefined
    ? open(repository).pipe(
        Effect.flatMap((opened) =>
          attempt("locate the Git directory", () => opened.path()),
        ),
        Effect.map((directory) => path.join(directory, "carry")),
      )
    : Effect.succeed(path.resolve(explicit));

/** The run journal shared by every run in a state directory. */
export const journalPath = (state: string) => path.join(state, "journal.db");

/** Where a run's manifest is written inside a state directory. */
export const manifestPath = (state: string, run: RunId) =>
  path.join(state, "runs", run, "manifest.json");
