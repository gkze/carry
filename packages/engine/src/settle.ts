/*
 * Settling one patch, first step: replay its current revision onto upstream
 * plus its dependencies and check it. A failing patch either needs a repair,
 * recorded with its context and a snapshot of the failed worktree, or settles
 * here when no repair will run.
 */
import { Effect, Schema } from "effect";

import { Settlement } from "@carry/domain/settlement";

import { prepareBase } from "./base";
import type { BaseInput } from "./base";
import { attemptCurrent } from "./current";
import { InvalidPatch, PatchBlocked } from "./errors";
import { gatherContext } from "./repair-context";
import { NeedsRepair } from "./repair-state";
import { snapshotWorktree } from "./repair-turn";
import { keep } from "./run";
import type { RunContext } from "./run";
import { workspace } from "./workspace";

export const Step = Schema.Union([
  Schema.TaggedStruct("Settled", { settlement: Settlement }),
  NeedsRepair,
]);
export type Step = typeof Step.Type;

const settled = (settlement: Settlement): Step => ({
  _tag: "Settled",
  settlement,
});

export const settle = (context: RunContext, input: BaseInput) =>
  Effect.gen(function* () {
    const { dependencies, patch } = input;
    const blocked = dependencies.find(
      (id) => input.settled.get(id)?._tag === "Dropped",
    );
    if (blocked !== undefined) {
      const reason = `requires ${blocked}, which is dropped`;
      if (!patch.droppable)
        return yield* new PatchBlocked({ patch: patch.id, reason });
      return settled({ _tag: "Dropped", patch: patch.id, reason });
    }
    const captured = context.capture.sources.find(
      (entry) => entry.patch === patch.id,
    );
    if (captured === undefined)
      return yield* new InvalidPatch({
        patch: patch.id,
        reason: "was not captured",
      });
    const { worktree } = yield* workspace(
      context,
      `patch-${patch.id}`,
      context.capture.upstream,
    );
    const base = yield* prepareBase(context, worktree, input);
    const { source } = captured;
    const current = yield* attemptCurrent(context, {
      base,
      patch,
      source,
      worktree,
    });
    if (current._tag === "Accepted") return settled(current);
    const request = yield* gatherContext({
      base,
      failure: current.failure,
      patch,
      repository: worktree.repository,
      source,
      upstream: context.capture.upstream,
    });
    const snapshot = yield* snapshotWorktree(context, worktree, base);
    yield* keep(worktree.repository, context.payload.run, base);
    return {
      _tag: "NeedsRepair",
      base,
      failure: current.failure,
      request,
      snapshot,
      source,
    } satisfies Step;
  });
