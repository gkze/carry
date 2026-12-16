/*
 * Building a stack candidate: replay the shipped settlements, in order, onto
 * the captured upstream tip, and stop at the first conflict.
 */
import { Effect } from "effect";

import { stackMessage } from "#src/messages";
import { replay } from "#src/replay";
import type { RunContext } from "#src/run";
import { refreshReplay } from "#src/steps";
import type { PatchId } from "@carry/domain/identifiers";
import { isShipped } from "@carry/domain/settlement";
import type { Settlement, StackManifest } from "@carry/domain/settlement";
import { reset } from "@carry/git/worktree";
import type { Worktree } from "@carry/git/worktree";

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
  reset(worktree, context.capture.upstream).pipe(
    Effect.andThen(
      Effect.reduce(
        settlements.filter((entry) => isShipped(entry)),
        (): Built => ({
          _tag: "Built",
          stack: [],
          tip: context.capture.upstream,
        }),
        (state, settlement) => {
          if (state._tag === "Conflicted") return Effect.succeed(state);
          return replay(refreshReplay(context, worktree.repository), {
            base: state.tip,
            commit: settlement.commit,
            message: stackMessage(settlement.commit),
            worktree,
          }).pipe(
            Effect.map((replayed): Built => {
              if (replayed._tag === "Conflicted")
                return {
                  _tag: "Conflicted",
                  patch: settlement.patch,
                  paths: replayed.paths,
                };
              if (replayed._tag === "Unchanged")
                return {
                  _tag: "Conflicted",
                  patch: settlement.patch,
                  paths: [],
                };
              return {
                _tag: "Built",
                stack: [
                  ...state.stack,
                  {
                    commit: replayed.commit,
                    patch: settlement.patch,
                    ...(replayed.regenerated === undefined
                      ? {}
                      : { regenerated: replayed.regenerated }),
                  },
                ],
                tip: replayed.commit,
              };
            }),
          );
        },
      ),
    ),
  );
