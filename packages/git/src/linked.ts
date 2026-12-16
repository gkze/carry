/** Ownership and lifecycle of linked worktree registrations. */
import fs from "node:fs/promises";
import path from "node:path";

import * as Es from "@gkze/carry-es-git";
import { Effect } from "effect";

import type { Sha } from "@carry/domain/identifiers";

import { attempt, attemptAsync, isMissing } from "./repository";
import type { Repository } from "./repository";
import type { Worktree } from "./worktree";

const inspect = async (entry: string) => {
  const stat = await fs.lstat(entry).catch((error: unknown) => {
    if (isMissing(error)) return;
    throw error;
  });
  if (stat === undefined) return false;
  if (!stat.isDirectory())
    throw new Error(`expected an unlinked directory at ${entry}`);
  return true;
};

/**
 * The state layout has a worktrees root and a per-run directory. Check both
 * before recursive creation can follow a redirected parent.
 */
const checkLocation = async (directory: string) => {
  const parent = path.dirname(directory);
  // Inspecting a child is safe only after validating its parent.
  if ((await inspect(path.dirname(parent))) && (await inspect(parent)))
    await inspect(directory);
};

/** A registry name alone never authorizes resetting or deleting a checkout. */
const ownedWorktree = (
  repository: Repository,
  name: string,
  directory: string,
) =>
  attemptAsync(`check worktree ${name}`, async () => {
    await checkLocation(directory);
    const tree = repository.findWorktree(name);
    const expected = path.join(
      await fs.realpath(path.dirname(directory)),
      path.basename(directory),
    );
    const registered = path.resolve(tree.path());
    if (registered !== expected && registered !== path.resolve(directory))
      throw new Error(`worktree ${name} belongs to another directory`);
    return tree;
  });

/**
 * Open the linked worktree `name`, creating it at `directory` when absent.
 * libgit2 creates a branch named after a new worktree; Carry detaches the
 * worktree and deletes that branch, including on recovery from a crash before
 * detachment.
 */
export const openWorktree = (
  repository: Repository,
  { at, directory, name }: { at: Sha; directory: string; name: string },
) =>
  Effect.gen(function* () {
    yield* attemptAsync(`prepare ${directory}`, async () => {
      await checkLocation(directory);
      await fs.mkdir(path.dirname(directory), { recursive: true });
    });
    const exists = yield* attempt(`open worktree ${name}`, () =>
      repository.worktrees().includes(name),
    );
    if (exists) {
      const tree = yield* ownedWorktree(repository, name, directory);
      const opened = yield* attempt(`open worktree ${name}`, () => {
        const existing = Es.openRepositoryFromWorktree(tree);
        if (!existing.headDetached()) {
          if (existing.head().name() !== `refs/heads/${name}`)
            throw new Error("unexpected worktree branch");
          existing.setHeadDetached(existing.getCommit(at));
          repository.getReference(`refs/heads/${name}`).delete();
        }
        return existing;
      });
      return { directory, repository: opened } satisfies Worktree;
    }
    /*
     * Start the worktree on its own branch at `at`, so creating it never
     * depends on the repository's HEAD, which may be unborn.
     */
    yield* attempt(`open worktree ${name}`, () => {
      repository.createBranch(name, repository.getCommit(at), { force: false });
    });
    const created = yield* attempt(`open worktree ${name}`, () => {
      const opened = Es.openRepositoryFromWorktree(
        repository.worktree(name, directory, { refName: `refs/heads/${name}` }),
      );
      opened.setHeadDetached(opened.getCommit(at));
      repository.getReference(`refs/heads/${name}`).delete();
      return opened;
    }).pipe(
      Effect.onError(() =>
        attempt(`clean up branch ${name}`, () => {
          repository.getReference(`refs/heads/${name}`).delete();
        }).pipe(
          Effect.tapError((cleanup) =>
            Effect.logWarning(
              `could not remove worktree branch ${name}: ${cleanup.message}`,
            ),
          ),
          Effect.ignore,
        ),
      ),
    );
    return { directory, repository: created } satisfies Worktree;
  });

/** The names of the repository's linked worktrees. */
export const worktreeNames = (repository: Repository) =>
  attempt("list worktrees", () => repository.worktrees());

/** Remove the linked worktree `name` and its files. */
export const removeWorktree = (
  repository: Repository,
  name: string,
  directory: string,
) =>
  Effect.gen(function* () {
    if (!(yield* worktreeNames(repository)).includes(name)) return;
    const tree = yield* ownedWorktree(repository, name, directory);
    yield* attempt(`remove worktree ${name}`, () => {
      tree.prune({ valid: true, workingTree: true });
    });
  });
