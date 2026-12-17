/* The first attempt: the current revision, replayed unchanged and checked. */
import { Effect } from "effect";

import type { RepairFailure } from "@carry/domain/repair";
import type { Settlement } from "@carry/domain/settlement";

import { patchMessage } from "./messages";
import { replay } from "./replay";
import type { Attempt, RunContext } from "./run";
import { checked, refreshReplay } from "./steps";

export type Current =
  | Extract<Settlement, { readonly _tag: "Accepted" | "Subsumed" }>
  | { readonly _tag: "Failed"; readonly failure: RepairFailure };

export const attemptCurrent = (context: RunContext, attempt: Attempt) =>
  Effect.gen(function* () {
    const { base, patch, source, worktree } = attempt;
    const replayed = yield* replay(
      refreshReplay(context, worktree.repository),
      { base, commit: source, message: patchMessage(patch.id), worktree },
    );
    if (replayed._tag === "Conflicted")
      return {
        _tag: "Failed",
        failure: { _tag: "Conflict", paths: replayed.paths },
      } satisfies Current;
    if (replayed._tag === "Unchanged")
      return { _tag: "Subsumed", patch: patch.id, source } satisfies Current;
    const result = yield* checked(context, {
      commands: patch.verify,
      commit: replayed.commit,
      directory: worktree.directory,
      workflows: patch.workflows?.verify,
    });
    if (result._tag === "Failed")
      return {
        _tag: "Failed",
        failure: { ...result, _tag: "VerificationFailed" },
      } satisfies Current;
    return {
      _tag: "Accepted",
      commit: replayed.commit,
      patch: patch.id,
      source,
      ...(replayed.regenerated === undefined
        ? {}
        : { regenerated: replayed.regenerated }),
    } satisfies Current;
  });
