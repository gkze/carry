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

import { droppableShipped, dropWithDependents } from "#src/drop-policy";
import { StackConflict, StackRejected } from "#src/errors";
import { applyStrip } from "#src/replay";
import { committer, keep, runRef, workspace } from "#src/run";
import type { RunContext } from "#src/run";
import { checked } from "#src/steps";
import { manifestVersion } from "@carry/domain/settlement";
import type { Settlement, StackManifest } from "@carry/domain/settlement";
import { setRef } from "@carry/git/refs";

import { build } from "./build";
import type { Built } from "./build";
import { conflictVictim } from "./drop";
import type { Dropping } from "./drop";

export const assemble = (
  context: RunContext,
  plan: Dropping["plan"],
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
        commands:
          payload.failed === undefined
            ? payload.config.verify
            : [
                ...payload.config.verify,
                ...(payload.config.repair?.downstream ?? []),
              ],
        commit: tip,
        directory: worktree.directory,
        workflows: payload.config.workflows?.verify,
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
    const resolveConflicts = (
      current: readonly Settlement[],
    ): Effect.Effect<
      {
        readonly built: Extract<Built, { readonly _tag: "Built" }>;
        readonly settlements: readonly Settlement[];
      },
      StackConflict | Effect.Error<ReturnType<typeof build>>,
      Effect.Services<ReturnType<typeof build>>
    > =>
      Effect.gen(function* () {
        const candidateBuild = yield* build(context, worktree, current);
        if (candidateBuild._tag === "Built")
          return { built: candidateBuild, settlements: current };
        const victim = yield* conflictVictim(dropping, current, candidateBuild);
        const paths = candidateBuild.paths.join(", ");
        const next =
          victim === undefined
            ? undefined
            : dropWithDependents(dropping, current, {
                reason: `conflicts with the stack in ${paths}`,
                victim,
              });
        if (next === undefined)
          return yield* new StackConflict({
            patch: candidateBuild.patch,
            paths: candidateBuild.paths,
            while: "assembly",
          });
        return yield* resolveConflicts(next);
      });
    const { built, settlements } = yield* resolveConflicts(initial);
    const { failed } = payload;
    if (
      failed !== undefined &&
      context.phase === "probe" &&
      built.tip !== (failed.stack.at(-1)?.commit ?? failed.upstream)
    )
      return yield* new StackRejected({
        command: ["recover"],
        exitCode: 1,
        output: "The stack changed since the failed promotion",
      });
    const initialCheck = yield* stackChecks(built.tip);
    if (context.phase === "probe" && initialCheck._tag === "Failed")
      return yield* new StackRejected({
        command: initialCheck.command,
        exitCode: initialCheck.exitCode,
        output: initialCheck.output,
      });
    const final: {
      readonly built: Extract<Built, { readonly _tag: "Built" }>;
      readonly settlements: readonly Settlement[];
    } =
      initialCheck._tag === "Passed"
        ? { built, settlements }
        : yield* Effect.gen(function* () {
            const failure = initialCheck;
            const candidates = droppableShipped(dropping, settlements);
            const findPassing = (
              index: number,
            ): Effect.Effect<
              | {
                  readonly built: Extract<Built, { readonly _tag: "Built" }>;
                  readonly settlements: readonly Settlement[];
                }
              | undefined,
              Effect.Error<ReturnType<typeof passing>>,
              Effect.Services<ReturnType<typeof passing>>
            > =>
              Effect.gen(function* () {
                const candidate = candidates[index];
                if (candidate === undefined) return;
                const passed = yield* passing(
                  dropWithDependents(dropping, settlements, {
                    reason:
                      `the stack fails ${failure.command.join(" ")} ` +
                      "with it",
                    victim: candidate.patch,
                  }),
                );
                return passed ?? (yield* findPassing(index + 1));
              });
            const recovered = yield* findPassing(0);
            if (recovered === undefined)
              return yield* new StackRejected({
                command: failure.command,
                exitCode: failure.exitCode,
                output: failure.output,
              });
            return recovered;
          });
    const candidate = yield* applyStrip({
      base: final.built.tip,
      identity: committer(context),
      keep: (commit) => keep(repository, payload.run, commit),
      paths: payload.config.strip,
      worktree,
    });
    if (candidate === failed?.candidate)
      return yield* new StackRejected({
        command: ["recover"],
        exitCode: 1,
        output: "No corrected revision to promote",
      });
    yield* setRef(repository, runRef(payload.run, "candidate"), candidate);
    const manifest: StackManifest = {
      candidate,
      ...(payload.failed === undefined
        ? {}
        : { recoveredFrom: payload.failed.candidate }),
      config: capture.config,
      run: payload.run,
      settlements: final.settlements,
      stack: final.built.stack,
      upstream: capture.upstream,
      version: manifestVersion,
      ...(capture.previous === undefined ? {} : { previous: capture.previous }),
    };
    return manifest;
  });
