import { Effect, FileSystem, Option, Schema } from "effect";

import { RunId } from "@carry/domain/identifiers";
import type { PatchId } from "@carry/domain/identifiers";
import type { ContextSource } from "@carry/domain/repair";

import { loadManifest, runDirectory, runsDirectory } from "./files";
import { recentRuns } from "./recent-runs";
import type { RefreshPayload } from "./run";

const fsConcurrency = 16;

/** Use only structured outcomes from retained manifests, never transcripts. */
export const priorRuns = ({ state, run }: RefreshPayload, patch: PatchId) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const names = (yield* fs.readDirectory(runsDirectory(state))).filter(
      Schema.is(RunId),
    );
    const inspect = (name: RunId) =>
      fs.lstat(runDirectory(state, name)).pipe(
        Effect.map((info) =>
          info.type === "Directory"
            ? Option.some({
                name,
                time: Option.match(info.mtime, {
                  onNone: () => 0,
                  onSome: (date) => date.getTime(),
                }),
              })
            : Option.none(),
        ),
        Effect.orElseSucceed(() => Option.none()),
      );
    const dated = (yield* Effect.all(
      names.map((name) => inspect(name)),
      { concurrency: fsConcurrency },
    )).flatMap((entry) => Option.toArray(entry));
    const notes = (yield* Effect.forEach(
      recentRuns(dated, run),
      (name) =>
        loadManifest(`${runDirectory(state, name)}/manifest.json`).pipe(
          Effect.option,
          Effect.map((report) => {
            if (Option.isNone(report) || report.value.run !== name) return [];
            const outcome = report.value.settlements.find(
              (entry) => entry.patch === patch,
            );
            return outcome === undefined
              ? []
              : [`${name}: ${outcome._tag} on ${report.value.upstream}`];
          }),
        ),
      { concurrency: fsConcurrency },
    )).flat();
    return {
      coverage: "partial",
      note:
        notes.length === 0 ? "no matching recent manifests" : notes.join("\n"),
    } satisfies ContextSource;
  }).pipe(
    Effect.orElseSucceed((): ContextSource => ({
      coverage: "unavailable",
      note: "cannot read run history",
    })),
  );
