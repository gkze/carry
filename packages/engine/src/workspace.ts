/* The worktree a run uses for one purpose, created on first use. */
import path from "node:path";

import { Effect } from "effect";

import type { Sha } from "@carry/domain/identifiers";
import { open } from "@carry/git/repository";
import { openWorktree } from "@carry/git/worktree";

import { worktreeName } from "./run";
import type { RunContext } from "./run";

export const workspace = ({ payload }: RunContext, purpose: string, at: Sha) =>
  Effect.gen(function* () {
    const repository = yield* open(payload.repository);
    const worktree = yield* openWorktree(repository, {
      at,
      directory: path.join(payload.state, "worktrees", payload.run, purpose),
      name: worktreeName(payload.run, purpose),
    });
    return { repository, worktree };
  });
