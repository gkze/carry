/*
 * Holding a patch ships the revision the previous published stack carried.
 * When that fails too, a droppable patch is left out; any other blocks the
 * run. Either way an adapted revision awaiting review is kept, so it can still
 * be reviewed.
 */
import { Effect } from "effect";

import type { Sha } from "@carry/domain/identifiers";
import type { Settlement } from "@carry/domain/settlement";

import { PatchBlocked } from "./errors";
import { lineage } from "./lineage";
import { patchMessage } from "./messages";
import { replay } from "./replay";
import type { Attempt, RunContext } from "./run";
import { checked, refreshReplay } from "./steps";

const unshippable = (
  patch: Attempt["patch"],
  reason: string,
  proposal: Sha | undefined,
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

export interface Hold {
  readonly attempt: Attempt;
  /** An adapted revision that awaits review instead of shipping. */
  readonly proposal?: Sha;
  readonly reason: string;
}

/**
 * The published stack's commit for a patch and the patch commit it was replayed
 * from. Only the stack's own commits are read, however upstream's history
 * changed underneath it.
 */
export const publishedRevision = (
  repository: Attempt["worktree"]["repository"],
  previous: Sha,
  patch: Attempt["patch"]["id"],
) =>
  lineage(repository, previous).pipe(
    Effect.map(({ commits }) => {
      const carried = commits.find((entry) => entry.patch === patch);
      return carried === undefined
        ? undefined
        : { commit: carried.id, source: carried.source ?? carried.id };
    }),
  );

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
    const result = yield* checked(context, {
      commands: patch.verify,
      commit: replayed.commit,
      directory: worktree.directory,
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
