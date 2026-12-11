/*
 * Building a stack candidate: replay the shipped settlements, in order, onto
 * the captured upstream tip, and stop at the first conflict.
 */
import { Effect } from "effect";

import type { PatchId } from "@carry/domain/identifiers";
import { isShipped } from "@carry/domain/settlement";
import type { Settlement, StackManifest } from "@carry/domain/settlement";
import { reset } from "@carry/git/worktree";
import type { Worktree } from "@carry/git/worktree";

import { stackMessage } from "./messages";
import { replay } from "./replay";
import type { RunContext } from "./run";
import { refreshReplay } from "./steps";

export type Built =
  | {
      readonly _tag: "Built";
      readonly stack: StackManifest["stack"];
      readonly tip: StackManifest["candidate"];
    }
  | {
      readonly _tag: "Conflicted";
      readonly patch: PatchId;
      readonly paths: readonly string[];
    };

/** Replay the shipped settlements onto upstream in order. */
export const build = (
  context: RunContext,
  worktree: Worktree,
  settlements: readonly Settlement[],
) =>
  Effect.gen(function* () {
    let tip = context.capture.upstream;
    yield* reset(worktree, tip);
    const stack: StackManifest["stack"][number][] = [];
    for (const settlement of settlements.filter((entry) => isShipped(entry))) {
      const replayed = yield* replay(
        refreshReplay(context, worktree.repository),
        {
          base: tip,
          commit: settlement.commit,
          message: stackMessage(settlement.commit),
          worktree,
        },
      );
      if (replayed._tag === "Conflicted")
        return {
          _tag: "Conflicted",
          patch: settlement.patch,
          paths: replayed.paths,
        } satisfies Built;
      if (replayed._tag === "Unchanged")
        return {
          _tag: "Conflicted",
          patch: settlement.patch,
          paths: [],
        } satisfies Built;
      tip = replayed.commit;
      stack.push({
        commit: tip,
        patch: settlement.patch,
        ...(replayed.regenerated === undefined
          ? {}
          : { regenerated: replayed.regenerated }),
      });
    }
    return { _tag: "Built", stack, tip } satisfies Built;
  });
