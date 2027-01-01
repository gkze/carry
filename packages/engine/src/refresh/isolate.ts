import { Effect, Schema } from "effect";
import { Activity } from "effect/workflow";

import { asGitFailure, RefreshError } from "#src/errors";
import { uniqueRegression } from "#src/recovery-policy";
import { workspace } from "#src/run";
import type { RunContext } from "#src/run";
import { checked } from "#src/steps";
import { PatchId } from "@carry/domain/identifiers";
import type { Sha } from "@carry/domain/identifiers";
import type { Settlement } from "@carry/domain/settlement";
import { parent } from "@carry/git/history";
import { reset } from "@carry/git/worktree";

const isolate = (
  context: RunContext,
  entries: readonly Settlement[],
  probe: Pick<Parameters<typeof checked>[1], "commands" | "workflows"> & {
    readonly exitCode: number;
  },
) =>
  Effect.gen(function* () {
    const { worktree, repository } = yield* workspace(
      context,
      "isolate",
      context.capture.upstream,
    );
    const check = (commit: Sha) =>
      Effect.gen(function* () {
        yield* reset(worktree, commit);
        return yield* checked(context, {
          ...probe,
          commit,
          directory: worktree.directory,
        });
      });
    const results = yield* Effect.forEach(
      entries.filter((item) => item._tag === "Accepted"),
      (entry) =>
        Effect.gen(function* () {
          const result = yield* check(entry.commit);
          if (result._tag !== "Failed") return;
          const base = yield* check(yield* parent(repository, entry.commit));
          return {
            basePassed: base._tag === "Passed",
            id: entry.patch,
            reproduced: result.exitCode === probe.exitCode,
          };
        }),
      { concurrency: 1 },
    );
    const owner = uniqueRegression(
      results.filter((trial) => trial !== undefined),
    );
    return owner === undefined ? [] : [owner];
  });

export const isolateActivity = (...args: Parameters<typeof isolate>) =>
  Activity.make({
    error: RefreshError,
    execute: asGitFailure(isolate(...args)),
    name: "isolate-stack",
    success: Schema.Array(PatchId),
  });
