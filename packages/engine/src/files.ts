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
import type { PatchId, RunId } from "@carry/domain/identifiers";
import { plan } from "@carry/domain/plan";
import type { Plan } from "@carry/domain/plan";
import {
  PromotionManifest,
  ReviewManifest,
  StackManifest,
} from "@carry/domain/settlement";
import type {
  ReviewManifest as Reviews,
  StackManifest as Manifest,
} from "@carry/domain/settlement";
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

const decodeReviewManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ReviewManifest),
  { onExcessProperty: "error" },
);

/** Read and decode a review-only manifest a blocked refresh wrote. */
export const loadReviewManifest = (file: string) =>
  Effect.gen(function* () {
    const text = yield* readText(file);
    return yield* decodeReviewManifest(text).pipe(
      Effect.mapError(
        (cause) => new InputError({ path: file, reason: cause.message }),
      ),
    );
  });

const decodePromotionManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(PromotionManifest),
  { onExcessProperty: "error" },
);

/** Read and decode either a stack manifest or a review-only manifest. */
export const loadPromotionManifest = (file: string) =>
  Effect.gen(function* () {
    const text = yield* readText(file);
    return yield* decodePromotionManifest(text).pipe(
      Effect.mapError(
        (cause) => new InputError({ path: file, reason: cause.message }),
      ),
    );
  });

const encodeManifest = Schema.encodeEffect(StackManifest);
const encodeReviewManifest = Schema.encodeEffect(ReviewManifest);

/**
 * Write `content` to `file` atomically via a unique sibling temp file, cleaning
 * up the temp file if writing or renaming fails.
 */
export const writeFileAtomic = (file: string, content: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    const temp = `${file}.${randomUUID()}.tmp`;
    yield* fs.writeFileString(temp, content).pipe(
      Effect.andThen(fs.rename(temp, file)),
      Effect.onError(() =>
        fs.remove(temp, { force: true }).pipe(Effect.ignore),
      ),
    );
  });

/** Write a manifest as indented JSON atomically, creating its directory. */
export const writeManifest = (file: string, manifest: Manifest) =>
  encodeManifest(manifest).pipe(
    Effect.orDie,
    Effect.flatMap((encoded) =>
      writeFileAtomic(file, `${JSON.stringify(encoded, undefined, 2)}\n`).pipe(
        Effect.mapError(
          (cause) => new InputError({ path: file, reason: cause.message }),
        ),
      ),
    ),
  );

/** Write a review-only manifest as indented JSON atomically. */
export const writeReviewManifest = (file: string, manifest: Reviews) =>
  encodeReviewManifest(manifest).pipe(
    Effect.orDie,
    Effect.flatMap((encoded) =>
      writeFileAtomic(file, `${JSON.stringify(encoded, undefined, 2)}\n`).pipe(
        Effect.mapError(
          (cause) => new InputError({ path: file, reason: cause.message }),
        ),
      ),
    ),
  );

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

/** Keep databases outside the run artifacts uploaded by CI. */
export const journalsRoot = (state: string) => path.join(state, "journals");

export const journalDirectory = (state: string, run: string) =>
  path.join(journalsRoot(state), run);

/** Omit the run only for the original shared journal. */
export const journalPath = (state: string, run?: RunId) =>
  path.join(
    run === undefined ? state : journalDirectory(state, run),
    "journal.db",
  );

export const prunedRoot = (state: string) => path.join(state, "pruned");

export const prunedPath = (state: string, run: string) =>
  path.join(prunedRoot(state), run);

/** The directory holding every run's reports and manifests. */
export const runsDirectory = (state: string) => path.join(state, "runs");

/** The directory that holds one run's manifest and reports. */
export const runDirectory = (state: string, run: RunId) =>
  path.join(runsDirectory(state), run);

/** Where a run's manifest is written inside a state directory. */
export const manifestPath = (state: string, run: RunId) =>
  path.join(runDirectory(state, run), "manifest.json");

/** Where a blocked run's review-only manifest is written. */
export const reviewsPath = (state: string, run: RunId) =>
  path.join(runDirectory(state, run), "reviews.json");

/** Where a run's transfer repository is written beside its manifest. */
export const runTransferPath = (state: string, run: RunId) =>
  path.join(runDirectory(state, run), "transfer.git");

/** Where a run's incremental progress is written inside a state directory. */
export const progressPath = (state: string, run: RunId) =>
  path.join(runDirectory(state, run), "progress.json");

/** Where a patch's repair turns are recorded inside a state directory. */
export const repairLogPath = (state: string, run: RunId, patch: PatchId) =>
  path.join(runDirectory(state, run), "repairs", `${patch}.json`);

/** Where a run's configuration digest marker is written. */
export const runMarkerPath = (state: string, run: RunId) =>
  path.join(runDirectory(state, run), "config");

export const worktreesRoot = (state: string) => path.join(state, "worktrees");

/** The directory holding one run's linked worktrees. */
export const worktreesDirectory = (state: string, run: RunId) =>
  path.join(worktreesRoot(state), run);

/** A linked worktree's expected location during both use and cleanup. */
export const workspacePath = (state: string, run: RunId, purpose: string) =>
  path.join(worktreesDirectory(state, run), purpose);

/** The content-keyed check cache file inside a state directory. */
export const checkCachePath = (state: string) =>
  path.join(state, "cache", "checks.json");
