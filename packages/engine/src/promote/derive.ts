/*
 * Promotion re-derives the stack in a worktree of its own, named after the
 * candidate, and removes the worktree afterwards whatever the outcome.
 */
import { createHash } from "node:crypto";
import path from "node:path";

import { Effect } from "effect";

import type { Repository } from "@carry/git/repository";
import { openWorktree, removeWorktree } from "@carry/git/worktree";

import { derive } from "../derive/derive";
import type { Derivation } from "../derive/derive";
import { worktreesRoot } from "../files";

/** Hex digits of the candidate's digest in the worktree's name. */
const nameDigits = 12;

/** Re-derive the manifest in a temporary worktree under `state`. */
export const deriveCandidate = (
  repository: Repository,
  state: string,
  derivation: Omit<Derivation, "worktree">,
) => {
  const { manifest } = derivation;
  const name = `carry-promote-${createHash("sha256")
    .update(manifest.candidate)
    .digest("hex")
    .slice(0, nameDigits)}`;
  return Effect.acquireUseRelease(
    openWorktree(repository, {
      at: manifest.upstream,
      directory: path.join(worktreesRoot(state), "promote", name),
      name,
    }),
    (worktree) => derive({ ...derivation, worktree }),
    () =>
      removeWorktree(repository, name).pipe(
        Effect.tapError((error) =>
          Effect.logWarning(
            `could not remove promotion worktree ${name}: ${error.message}`,
          ),
        ),
        Effect.ignore,
      ),
  ).pipe(Effect.scoped);
};
