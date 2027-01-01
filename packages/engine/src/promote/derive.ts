/*
 * Promotion re-derives the stack in a worktree of its own, named after the
 * candidate, and removes the worktree afterwards whatever the outcome.
 */
import { createHash } from "node:crypto";
import path from "node:path";

import { Effect } from "effect";

import { derive } from "#src/derive/derive";
import type { Derivation } from "#src/derive/derive";
import { worktreesRoot } from "#src/files";
import { isReviewManifest } from "@carry/domain/settlement";
import { openWorktree, removeWorktree } from "@carry/git/linked";
import type { Repository } from "@carry/git/repository";

/** Hex digits of the candidate's digest in the worktree's name. */
const nameDigits = 12;

/** Re-derive the manifest in a temporary worktree under `state`. */
export const deriveCandidate = (
  repository: Repository,
  state: string,
  derivation: Omit<Derivation, "worktree">,
) => {
  const { manifest } = derivation;
  const seed = isReviewManifest(manifest)
    ? `reviews:${manifest.run}:${manifest.proposals
        .map(({ proposal }) => proposal)
        .join(",")}`
    : manifest.candidate;
  const name = `carry-promote-${createHash("sha256")
    .update(seed)
    .digest("hex")
    .slice(0, nameDigits)}`;
  const directory = path.join(worktreesRoot(state), "promote", name);
  return Effect.acquireUseRelease(
    openWorktree(repository, { at: manifest.upstream, directory, name }),
    (worktree) => derive({ ...derivation, worktree }),
    () =>
      removeWorktree(repository, name, directory).pipe(
        Effect.tapError((error) =>
          Effect.logWarning(
            `could not remove promotion worktree ${name}: ${error.message}`,
          ),
        ),
        Effect.ignore,
      ),
  ).pipe(Effect.scoped);
};
