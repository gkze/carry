/*
 * What every step of one refresh run shares: its payload, the inputs its
 * capture recorded, the refs it owns, and the identity it commits as.
 */
import { createHash } from "node:crypto";
import path from "node:path";

import { Effect, Schema } from "effect";

import { CarryConfig } from "@carry/domain/config";
import type { Patch } from "@carry/domain/config";
import { PatchId, RunId, Sha } from "@carry/domain/identifiers";
import type { Identity } from "@carry/git/history";
import { setRef } from "@carry/git/refs";
import { open } from "@carry/git/repository";
import type { Repository } from "@carry/git/repository";
import { openWorktree } from "@carry/git/worktree";
import type { Worktree } from "@carry/git/worktree";

import { worktreesDirectory } from "./files";

export const RefreshPayload = Schema.Struct({
  config: CarryConfig,
  /** Absolute path of a checkout of the fork; its object store is shared. */
  repository: Schema.String,
  run: RunId,
  /** Absolute directory for worktrees; the journal lives beside it. */
  state: Schema.String,
});
export type RefreshPayload = typeof RefreshPayload.Type;

/** The run's inputs, fixed once so every later step agrees on them. */
export const Capture = Schema.Struct({
  /** The digest of the run's configuration; see `configDigest`. */
  config: Schema.String,
  /** The published branch's tip, absent before the first promotion. */
  previous: Schema.optionalKey(Sha),
  sources: Schema.Array(Schema.Struct({ patch: PatchId, source: Sha })),
  upstream: Sha,
  /**
   * Upstream's history no longer contains the base the patches were written on:
   * it was rewritten since they were last published.
   */
  upstreamRewritten: Schema.optionalKey(Schema.Boolean),
  /** The upstream tip's commit time, in seconds since the epoch. */
  upstreamTime: Schema.Int,
});
export type Capture = typeof Capture.Type;

export interface RunContext {
  readonly capture: Capture;
  readonly payload: RefreshPayload;
}

/** One patch revision being carried in its own worktree. */
export interface Attempt {
  /** Upstream plus the patch's dependencies. */
  readonly base: Sha;
  readonly patch: Patch;
  readonly source: Sha;
  readonly worktree: Worktree;
}

/** Refs a run owns locally; none of them is ever pushed. */
export const runRefPrefix = (run: string) => `refs/carry/runs/${run}/`;

/** One ref a run owns locally; none of them is ever pushed. */
export const runRef = (run: RunId, name: string) =>
  `${runRefPrefix(run)}${name}`;

/** The full local ref name for a branch. */
export const headRef = (branch: string) => `refs/heads/${branch}`;

/** The remote review branch where a gated adaptation waits. */
export const reviewRef = (patch: PatchId) => `refs/heads/carry/review/${patch}`;

/**
 * Carry's identity at a moment. Carry commits at the upstream tip's time, so
 * replaying the same inputs produces the same commits, in refresh and again in
 * promotion.
 */
export const carryIdentity = (timestamp: number): Identity => ({
  email: "carry@users.noreply.github.com",
  name: "Carry",
  timestamp,
});

/** The identity a run commits as. */
export const committer = ({ capture }: RunContext): Identity =>
  carryIdentity(capture.upstreamTime);

/** Hex digits of a digest kept in a worktree name. */
const nameDigits = 12;

/**
 * A run's own worktree for one purpose. The name carries a digest of the run
 * and purpose together, so `r` + `patch-a-stack` and `r-patch-a` + `stack`
 * never share a worktree.
 */
export const worktreeName = (run: string, purpose: string) =>
  `carry-${createHash("sha256")
    .update(JSON.stringify([run, purpose]))
    .digest("hex")
    .slice(0, nameDigits)}`;

/**
 * Keep `commit` reachable for the rest of the run. Every commit a step returns
 * is named by a run ref, so garbage collection cannot remove an object a
 * journaled result or a later promotion depends on.
 */
export const keep = (repository: Repository, run: RunId, commit: Sha) =>
  setRef(repository, runRef(run, `keep/${commit}`), commit);

/** The worktree a run uses for one purpose, created on first use. */
export const workspace = ({ payload }: RunContext, purpose: string, at: Sha) =>
  Effect.gen(function* () {
    const repository = yield* open(payload.repository);
    const worktree = yield* openWorktree(repository, {
      at,
      directory: path.join(
        worktreesDirectory(payload.state, payload.run),
        purpose,
      ),
      name: worktreeName(payload.run, purpose),
    });
    return { repository, worktree };
  });

export { GitFailure } from "./errors";
