/*
 * Files a run leaves for people, beside its manifest: progress after each
 * settlement, and each repair's turns. They are written from the workflow
 * body, which runs again on every resume while activities replay, so they are
 * complete even for a run that fails. Hosts read progress to report a failed
 * run and upload the directory for diagnosis; nothing reads them to decide.
 */
import { Effect, FileSystem, Schema } from "effect";

import { RunId } from "@carry/domain/identifiers";
import type { PatchId } from "@carry/domain/identifiers";
import { Settlement } from "@carry/domain/settlement";

import { progressPath, repairLogPath, writeFileAtomic } from "./files";
import { Turn } from "./repair/state";

export { runDirectory } from "./files";
export { writeBlockedReviews } from "./refresh/reviews";

export const Progress = Schema.Struct({
  run: RunId,
  settlements: Schema.Array(Settlement),
  upstreamRewritten: Schema.optionalKey(Schema.Boolean),
});
export type Progress = typeof Progress.Type;

const writeJson = (
  file: string,
  value: typeof Progress.Encoded | readonly (typeof Turn.Encoded)[],
) =>
  writeFileAtomic(file, `${JSON.stringify(value, undefined, 2)}\n`).pipe(
    Effect.tapError((error) =>
      Effect.logWarning(`could not write report ${file}: ${error.message}`),
    ),
    Effect.ignore,
  );

/** Record the settlements so far. */
export const writeProgress = (state: string, progress: Progress) =>
  Schema.encodeEffect(Progress)(progress).pipe(
    Effect.flatMap((encoded) =>
      writeJson(progressPath(state, progress.run), encoded),
    ),
    Effect.ignore,
  );

/** The settlements a run recorded before it stopped, if any. */
export const readProgress = (state: string, run: RunId) =>
  FileSystem.FileSystem.use((fs) =>
    fs.readFileString(progressPath(state, run)),
  ).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Progress))),
    Effect.option,
  );

/** Record one repair's turns, conversation included, for diagnosis. */
export const writeRepairLog = (
  { run, state }: { readonly run: RunId; readonly state: string },
  patch: PatchId,
  turns: readonly Turn[],
) =>
  Schema.encodeEffect(Schema.Array(Turn))(turns).pipe(
    Effect.flatMap((encoded) =>
      writeJson(repairLogPath(state, run, patch), encoded),
    ),
    Effect.ignore,
  );
