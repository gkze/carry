/*
 * Assembly replays every shipped patch commit, in plan order, onto upstream
 * and checks the result. A conflict here means two patches touch the same
 * code without one declaring the other in `requires`.
 *
 * Before failing the run, assembly leaves droppable patches out: on a
 * conflict, the conflicting patch or the latest earlier droppable patch that
 * touches the conflicted paths; on failing stack checks, the latest droppable
 * patch whose removal makes the checks pass. A dropped patch takes its
 * dependents with it, and a dependent that is not droppable fails the run.
 */
import { Effect } from "effect";

import type { Plan } from "@carry/domain/plan";
import { manifestVersion } from "@carry/domain/settlement";
import type { Settlement, StackManifest } from "@carry/domain/settlement";
import { setRef } from "@carry/git/refs";

import { build } from "./assemble-build";
import {
  conflictVictim,
  droppableShipped,
  dropWithDependents,
} from "./assemble-drop";
import type { Dropping } from "./assemble-drop";
import { StackConflict, StackRejected } from "./errors";
import { runRef } from "./run";
import type { RunContext } from "./run";
import { checked } from "./steps";
import { workspace } from "./workspace";

export const assemble = (
  context: RunContext,
  plan: Plan,
  initial: readonly Settlement[],
) =>
  Effect.gen(function* () {
    const { capture, payload } = context;
    const { repository, worktree } = yield* workspace(
      context,
      "stack",
      capture.upstream,
    );
    const dropping: Dropping = {
      patches: new Map(
        payload.config.patches.map((patch) => [patch.id, patch]),
      ),
      plan,
      worktree,
    };
    const stackChecks = (tip: StackManifest["candidate"]) =>
      checked(context, {
        commands: payload.config.verify,
        commit: tip,
        directory: worktree.directory,
      });
    /*
     * Build and check `trial`; the result when its checks pass, or `undefined`
     * when no trial was possible, it conflicts, or its checks fail.
     */
    const passing = (trial: readonly Settlement[] | undefined) =>
      Effect.gen(function* () {
        if (trial === undefined) return;
        const rebuilt = yield* build(context, worktree, trial);
        if (rebuilt._tag === "Conflicted") return;
        const retried = yield* stackChecks(rebuilt.tip);
        if (retried._tag === "Failed") return;
        return { built: rebuilt, result: retried, settlements: trial };
      });
    let settlements = initial;
    let built = yield* build(context, worktree, settlements);
    while (built._tag === "Conflicted") {
      const conflict = built;
      const victim = yield* conflictVictim(dropping, settlements, conflict);
      const paths = conflict.paths.join(", ");
      const next =
        victim === undefined
          ? undefined
          : dropWithDependents(dropping, settlements, {
              reason: `conflicts with the stack in ${paths}`,
              victim,
            });
      if (next === undefined)
        return yield* new StackConflict({
          patch: conflict.patch,
          paths: conflict.paths,
          while: "assembly",
        });
      settlements = next;
      built = yield* build(context, worktree, settlements);
    }
    let result = yield* stackChecks(built.tip);
    if (result._tag === "Failed") {
      const failure = result;
      for (const candidate of droppableShipped(dropping, settlements)) {
        const passed = yield* passing(
          dropWithDependents(dropping, settlements, {
            reason: `the stack fails ${failure.command.join(" ")} with it`,
            victim: candidate.patch,
          }),
        );
        if (passed !== undefined) {
          ({ built, result, settlements } = passed);
          break;
        }
      }
      if (result._tag === "Failed")
        return yield* new StackRejected({
          command: failure.command,
          exitCode: failure.exitCode,
          output: failure.output,
        });
    }
    yield* setRef(repository, runRef(payload.run, "candidate"), built.tip);
    const manifest: StackManifest = {
      candidate: built.tip,
      config: capture.config,
      run: payload.run,
      settlements,
      stack: built.stack,
      upstream: capture.upstream,
      version: manifestVersion,
      ...(capture.previous === undefined ? {} : { previous: capture.previous }),
    };
    return manifest;
  });
