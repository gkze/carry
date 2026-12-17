/*
 * Holding a patch ships the revision the previous published stack carried.
 * When that fails too, a droppable patch is left out; any other blocks the
 * run. Either way an adapted revision awaiting review is kept, so it can still
 * be reviewed.
 */
import { Effect } from "effect";

import type { PatchId, Sha } from "@carry/domain/identifiers";
import type { Settlement } from "@carry/domain/settlement";

import { droppedDependencyReason } from "./drop-policy";
import { PatchBlocked } from "./errors";
import { publishedRevision } from "./lineage";
import { patchMessage } from "./messages";
import { replay } from "./replay";
import type { Attempt, RunContext } from "./run";
import { checked, refreshReplay } from "./steps";

/** Drop a droppable patch, or fail the run with `PatchBlocked`. */
const unshippable = (
  patch: Attempt["patch"],
  reason: string,
  proposal?: Sha,
) => {
  const kept = proposal === undefined ? {} : { proposal };
  return patch.droppable
    ? Effect.succeed<Settlement>({
        _tag: "Dropped",
        patch: patch.id,
        reason,
        ...kept,
      })
    : Effect.fail(new PatchBlocked({ patch: patch.id, reason, ...kept }));
};

export const blockedBy = (patch: Attempt["patch"], dependency: PatchId) =>
  unshippable(patch, droppedDependencyReason(dependency));

export interface Hold {
  readonly attempt: Attempt;
  /** An adapted revision that awaits review instead of shipping. */
  readonly proposal?: Sha;
  readonly reason: string;
}

export const hold = (
  context: RunContext,
  { attempt, proposal, reason }: Hold,
) =>
  Effect.gen(function* () {
    const { base, patch, worktree } = attempt;
    const { previous } = context.capture;
    if (previous === undefined)
      return yield* unshippable(
        patch,
        `${reason}; nothing is published yet`,
        proposal,
      );
    const last = yield* publishedRevision(
      worktree.repository,
      previous,
      patch.id,
    );
    if (last === undefined)
      return yield* unshippable(
        patch,
        `${reason}; the published stack does not carry it`,
        proposal,
      );
    const replayed = yield* replay(
      refreshReplay(context, worktree.repository),
      { base, commit: last.commit, message: patchMessage(patch.id), worktree },
    );
    if (replayed._tag === "Conflicted")
      return yield* unshippable(
        patch,
        `${reason}; its published revision conflicts too`,
        proposal,
      );
    if (replayed._tag === "Unchanged")
      return {
        _tag: "Subsumed",
        patch: patch.id,
        source: last.source,
      } satisfies Settlement;
    const result = yield* checked(context, {
      commands: patch.verify,
      commit: replayed.commit,
      directory: worktree.directory,
      workflows: patch.workflows?.verify,
    });
    if (result._tag === "Failed")
      return yield* unshippable(
        patch,
        `${reason}; its published revision fails ${result.command.join(" ")}`,
        proposal,
      );
    const held: Settlement = {
      _tag: "Held",
      commit: replayed.commit,
      patch: patch.id,
      reason,
      source: last.source,
      ...(proposal === undefined ? {} : { proposal }),
      ...(replayed.regenerated === undefined
        ? {}
        : { regenerated: replayed.regenerated }),
    };
    return held;
  });
