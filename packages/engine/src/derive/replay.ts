/*
 * The replays promotion's derivation is built from. Every commit is replayed
 * with Carry's identity at upstream's commit time, and a conflict is resolved
 * only by taking the content the manifest claims, in paths a regeneration rule
 * covers.
 */
import { Effect } from "effect";

import { InvalidManifest } from "#src/errors";
import { replay, rulesFor } from "#src/replay";
import type { Regenerator, ReplayEnvironment } from "#src/replay";
import { carryIdentity } from "#src/run";
import type { CarryConfig, Patch } from "@carry/domain/config";
import type { PatchId, Sha } from "@carry/domain/identifiers";
import type { Plan } from "@carry/domain/plan";
import { isShipped } from "@carry/domain/settlement";
import type { PromotionManifest, Settlement } from "@carry/domain/settlement";
import { commit as readCommit, parent } from "@carry/git/history";
import { restorePaths } from "@carry/git/worktree";
import type { Worktree } from "@carry/git/worktree";

export interface Fetched {
  /** The published branch as promotion found it, if it exists. */
  readonly published?: Sha;
  /** Each patch branch's tip as promotion found it. */
  readonly patches: ReadonlyMap<PatchId, Sha | undefined>;
  /** Upstream's tip, fetched from the configured URL. */
  readonly upstream: Sha;
}

export interface Derivation {
  readonly config: CarryConfig;
  readonly fetched: Fetched;
  readonly manifest: PromotionManifest;
  readonly plan: Plan;
  readonly worktree: Worktree;
}

/** A derivation with the lookups and the commit time every step uses. */
export interface Deriving extends Derivation {
  readonly patches: ReadonlyMap<PatchId, Patch>;
  readonly settled: ReadonlyMap<PatchId, Settlement>;
  /** Upstream's commit time, which every replayed commit carries. */
  readonly time: number;
}

/** One commit to replay, and the content a conflict may take. */
export interface ReplayStep {
  /** Paths the refresh reported regenerating; absent allows every rule. */
  readonly allowed?: readonly string[];
  readonly base: Sha;
  /** The commit whose content resolves a conflict; absent disallows regen. */
  readonly claimed?: Sha;
  readonly commit: Sha;
  readonly message: (original: string) => string;
}

export const invalid = (reason: string) => new InvalidManifest({ reason });

/**
 * Resolve a conflict by taking `claimed`'s content, but only in paths a
 * regeneration rule covers and, when `allowed` is given, that the refresh
 * reported regenerating.
 */
const claimedContent =
  (
    rules: CarryConfig["regenerate"],
    claimed: Sha,
    allowed?: readonly string[],
  ): Regenerator =>
  (worktree, _base, paths) =>
    paths.every(
      (file) =>
        rulesFor(rules, file).length > 0 &&
        (allowed === undefined || allowed.includes(file)),
    )
      ? restorePaths(worktree, claimed, paths).pipe(Effect.as(paths))
      : Effect.undefined;

/** Build the lookups and read upstream's commit time. */
export const deriving = (input: Derivation) =>
  Effect.gen(function* () {
    const { config, manifest, worktree } = input;
    const patches = new Map<PatchId, Patch>(
      config.patches.map((patch) => [patch.id, patch]),
    );
    const settled = new Map<PatchId, Settlement>(
      manifest.settlements.map((entry) => [entry.patch, entry]),
    );
    const time = (yield* readCommit(worktree.repository, manifest.upstream))
      .committer.timestamp;
    return { ...input, patches, settled, time } satisfies Deriving;
  });

/** Replay one commit under promotion's derivation rules. */
export const replayStep = (context: Deriving, step: ReplayStep) => {
  const environment: ReplayEnvironment = {
    committer: carryIdentity(context.time),
    keep: () => Effect.void,
    regenerate:
      step.claimed === undefined
        ? () => Effect.undefined
        : claimedContent(context.config.regenerate, step.claimed, step.allowed),
  };
  return replay(environment, {
    base: step.base,
    commit: step.commit,
    message: step.message,
    worktree: context.worktree,
  });
};

/** Replay one commit; the new commit, or `undefined` when it did not commit. */
export const replayed = (context: Deriving, step: ReplayStep) =>
  replayStep(context, step).pipe(
    Effect.map((result) =>
      result._tag === "Committed" ? result.commit : undefined,
    ),
  );

/** A patch's base, derived toward the base `claimed` says it has. */
export const deriveBase = (context: Deriving, patch: PatchId, claimed?: Sha) =>
  Effect.reduce(
    context.plan.closure.get(patch) ?? [],
    () => context.manifest.upstream,
    (base, id) =>
      Effect.gen(function* () {
        const dependency = context.settled.get(id);
        if (dependency?._tag === "Subsumed") return base;
        if (dependency === undefined || !isShipped(dependency))
          return yield* invalid(
            `${patch} requires ${id}, which is not shipped`,
          );
        const next = yield* replayStep(context, {
          base,
          ...(claimed === undefined ? {} : { claimed }),
          commit: dependency.commit,
          message: (original) => original,
        });
        if (next._tag === "Conflicted")
          return yield* invalid(`${id} does not apply under ${patch}`);
        return next._tag === "Committed" ? next.commit : base;
      }),
  );

/** The parent of `commit`, which must be `patch`'s derived base. */
export const onDerivedBase = (context: Deriving, patch: PatchId, commit: Sha) =>
  Effect.gen(function* () {
    const below = yield* parent(context.worktree.repository, commit);
    if ((yield* deriveBase(context, patch, below)) !== below)
      return yield* invalid(`${commit} is not on ${patch}'s derived base`);
    return below;
  });
