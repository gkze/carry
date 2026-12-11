/*
 * Replaying one commit's own change onto a base, deterministically. When the
 * replay conflicts only in paths a regeneration rule covers, a regenerator
 * resolves them: refresh restores the base's version and runs the rule's
 * command; promotion takes the content the refresh recorded, because it never
 * runs repository code.
 */
import { Effect } from "effect";

import type { CarryConfig, Patch, Regeneration } from "@carry/domain/config";
import type { Sha } from "@carry/domain/identifiers";
import { commit as readCommit } from "@carry/git/history";
import type { Identity } from "@carry/git/history";
import { GitError } from "@carry/git/repository";
import {
  applyCommit,
  commitTree,
  removePaths,
  reset,
  stage,
} from "@carry/git/worktree";
import type { Worktree } from "@carry/git/worktree";

export type Replayed =
  | {
      readonly _tag: "Committed";
      readonly commit: Sha;
      /** Paths a regenerator resolved; absent when the replay was clean. */
      readonly regenerated?: readonly string[];
    }
  | { readonly _tag: "Unchanged" }
  | { readonly _tag: "Conflicted"; readonly paths: readonly string[] };

/**
 * Resolve conflicted `paths` in `worktree`, replayed onto `base`, returning the
 * paths it rewrote, or `undefined` when it cannot resolve all of them.
 */
export type Regenerator<R = never> = (
  worktree: Worktree,
  base: Sha,
  paths: readonly string[],
) => Effect.Effect<readonly string[] | undefined, GitError, R>;

/** A regenerator that resolves nothing. */
export const noRegeneration: Regenerator = () => Effect.undefined;

export interface ReplayEnvironment<R = never> {
  readonly committer: Identity;
  /** Called with every commit the replay creates, to keep it reachable. */
  readonly keep: (commit: Sha) => Effect.Effect<void, GitError>;
  readonly regenerate: Regenerator<R>;
}

export interface Replay {
  readonly base: Sha;
  readonly commit: Sha;
  /** Derive the replayed commit's message from the original's. */
  readonly message: (original: string) => string;
  readonly worktree: Worktree;
}

const escape = (text: string) =>
  text.replaceAll(/[.+?^${}()|[\]\\]/gu, String.raw`\$&`);

/** Whether `file` matches a rule path, where `*` stays within a component. */
export const matchesPath = (pattern: string, file: string) =>
  new RegExp(`^${escape(pattern).replaceAll("*", "[^/]*")}$`, "u").test(file);

/** The rules that cover `file`. */
export const rulesFor = (rules: readonly Regeneration[], file: string) =>
  rules.filter(({ paths }) =>
    paths.some((pattern) => matchesPath(pattern, file)),
  );

/** Paths an adapted revision may change and still ship without review. */
export const inScope = (
  allowed: readonly string[],
  rules: readonly Regeneration[],
  file: string,
) => allowed.includes(file) || rulesFor(rules, file).length > 0;

/**
 * Why an adapted revision must wait for human review rather than ship directly,
 * or `undefined` when it is permitted to ship. Enforced identically during
 * repair adoption and zero-trust promotion verification.
 */
export const adaptationReviewReason = (
  config: Pick<CarryConfig, "verify">,
  patch: Pick<Patch, "sensitive" | "verify">,
  outside: readonly string[],
): string | undefined => {
  if (outside.length > 0) {
    const files = outside.join(", ");
    return `the adaptation changes paths the patch does not: ${files}`;
  }
  if (patch.verify.length === 0 && config.verify.length === 0)
    return "no configured check covers the adaptation";
  if (patch.sensitive) return "the patch is sensitive";
  return undefined;
};

/** Canonical commit message for a post-verification path-stripping commit. */
export const stripCommitMessage = "carry: strip configured paths\n";

export interface StripRequest {
  readonly base: Sha;
  readonly identity: Identity;
  readonly keep: (commit: Sha) => Effect.Effect<void, GitError>;
  readonly paths: readonly string[];
  readonly worktree: Worktree;
}

/**
 * Remove `paths` from `base` as one deterministic commit, or return `base`
 * unchanged when `paths` is empty or removes nothing. Shared by assembly and
 * zero-trust promotion derivation so both produce the exact same object.
 */
export const applyStrip = ({
  base,
  identity,
  keep,
  paths,
  worktree,
}: StripRequest) =>
  Effect.gen(function* () {
    if (paths.length === 0) return base;
    yield* reset(worktree, base);
    yield* removePaths(worktree, paths);
    const staged = yield* stage(worktree);
    if (staged._tag !== "Tree")
      return yield* new GitError({
        operation: "strip paths",
        reason: `conflicted paths remain: ${staged.paths.join(", ")}`,
      });
    const baseTree = (yield* readCommit(worktree.repository, base)).treeId;
    if (staged.tree === baseTree) return base;
    const stripped = yield* commitTree(worktree, {
      author: identity,
      committer: identity,
      message: stripCommitMessage,
      parent: base,
      tree: staged.tree,
    });
    yield* keep(stripped);
    return stripped;
  });

/**
 * Replay `commit`'s change onto `base`, keeping its author. A conflict the
 * regenerator cannot resolve leaves the worktree mid-replay, with markers, for
 * a repair engine to resolve.
 */
export const replay = <R>(env: ReplayEnvironment<R>, input: Replay) =>
  Effect.gen(function* () {
    const { worktree } = input;
    yield* reset(worktree, input.base);
    const applied = yield* applyCommit(worktree, input.commit);
    const regenerated =
      applied._tag === "Conflicted"
        ? yield* env.regenerate(worktree, input.base, applied.paths)
        : undefined;
    if (applied._tag === "Conflicted" && regenerated === undefined)
      return applied satisfies Replayed;
    const staged = yield* stage(worktree);
    if (staged._tag === "Conflicted") return staged satisfies Replayed;
    const baseTree = (yield* readCommit(worktree.repository, input.base))
      .treeId;
    if (staged.tree === baseTree)
      return { _tag: "Unchanged" } satisfies Replayed;
    const original = yield* readCommit(worktree.repository, input.commit);
    const commit = yield* commitTree(worktree, {
      author: original.author,
      committer: env.committer,
      message: input.message(original.message),
      parent: input.base,
      tree: staged.tree,
    });
    yield* env.keep(commit);
    return {
      _tag: "Committed",
      commit,
      ...(regenerated === undefined ? {} : { regenerated }),
    } satisfies Replayed;
  });
