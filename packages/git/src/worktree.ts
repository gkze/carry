/*
 * Worktrees: applying a commit's change on disk, inspecting the result, and
 * committing it with explicit identities, so the same inputs always produce
 * the same commit.
 */
import fs from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";
import * as Es from "es-git";

import type { Sha } from "@carry/domain/identifiers";

import type { Identity } from "./history";
import {
  attempt,
  attemptAsync,
  isMissing,
  toSha,
  toSignature,
} from "./repository";
import type { Repository } from "./repository";

/** Index entry flags hold the merge stage in bits 12 and 13. */
const stageShift = 12;
const stageMask = 0b11;

export interface Worktree {
  readonly directory: string;
  readonly repository: Repository;
}

/**
 * Open the linked worktree `name`, creating it at `directory` when absent.
 * libgit2 creates a branch named after a new worktree; Carry detaches the
 * worktree and deletes that branch, also on every later open, so a crash
 * between the two never leaves the branch behind.
 */
export const openWorktree = (
  repository: Repository,
  { at, directory, name }: { at: Sha; directory: string; name: string },
) =>
  Effect.gen(function* () {
    yield* attemptAsync(`prepare ${directory}`, () =>
      fs.mkdir(path.dirname(directory), { recursive: true }),
    );
    const exists = yield* attempt(`open worktree ${name}`, () =>
      repository.worktrees().includes(name),
    );
    if (exists) {
      const opened = yield* attempt(`open worktree ${name}`, () => {
        const existing = Es.openRepositoryFromWorktree(
          repository.findWorktree(name),
        );
        if (!existing.headDetached())
          existing.setHeadDetached(existing.getCommit(at));
        repository.findBranch(name, "Local")?.delete();
        return existing;
      });
      return { directory, repository: opened } satisfies Worktree;
    }
    /*
     * Start the worktree on its own branch at `at`, so creating it never
     * depends on the repository's HEAD, which may be unborn.
     */
    yield* attempt(`open worktree ${name}`, () => {
      repository.createBranch(name, repository.getCommit(at), { force: true });
    });
    const created = yield* attempt(`open worktree ${name}`, () => {
      const opened = Es.openRepositoryFromWorktree(
        repository.worktree(name, directory, { refName: `refs/heads/${name}` }),
      );
      opened.setHeadDetached(opened.getCommit(at));
      repository.findBranch(name, "Local")?.delete();
      return opened;
    }).pipe(
      Effect.onError(() =>
        attempt(`clean up branch ${name}`, () => {
          repository.findBranch(name, "Local")?.delete();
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

/** Discard every change and any operation in progress; detach at `at`. */
export const reset = ({ repository }: Worktree, at: Sha) =>
  attempt(`reset to ${at}`, () => {
    repository.cleanupState();
    repository.setHeadDetached(repository.getCommit(at));
    repository.checkoutHead({
      force: true,
      removeIgnored: true,
      removeUntracked: true,
    });
  });

const conflicted = (index: Es.Index) => {
  const paths = new Set<string>();
  for (const entry of index.entries())
    if (((entry.flags >> stageShift) & stageMask) !== 0)
      paths.add(entry.path.toString("utf8"));
  return [...paths].toSorted();
};

export type Applied =
  | { readonly _tag: "Clean" }
  | { readonly _tag: "Conflicted"; readonly paths: readonly string[] };

/**
 * Apply a single-parent commit's change to the worktree and its index. A
 * conflict is an outcome, leaving markers in the files for a repair engine.
 */
export const applyCommit = ({ repository }: Worktree, commit: Sha) =>
  attempt(`apply ${commit}`, (): Applied => {
    repository.cherrypick(repository.getCommit(commit), {
      mergeOptions: { failOnConflict: false },
    });
    const paths = conflicted(repository.index());
    return paths.length === 0
      ? { _tag: "Clean" }
      : { _tag: "Conflicted", paths };
  });

export type Staged =
  | { readonly _tag: "Tree"; readonly tree: string }
  | { readonly _tag: "Conflicted"; readonly paths: readonly string[] };

/**
 * Stage the worktree as it now stands, including deletions, and write its tree.
 * Paths that remain unmerged are reported instead.
 */
export const stage = ({ repository }: Worktree) =>
  attempt("stage the worktree", (): Staged => {
    const index = repository.index();
    index.addAll(["*"]);
    index.updateAll(["*"]);
    index.write();
    const paths = conflicted(index);
    return paths.length === 0
      ? { _tag: "Tree", tree: index.writeTree() }
      : { _tag: "Conflicted", paths };
  });

export interface CommitSpec {
  readonly author: Identity;
  readonly committer: Identity;
  readonly message: string;
  readonly parent: Sha;
  readonly tree: string;
}

/** Commit `tree` on `parent`, then detach the worktree at the new commit. */
export const commitTree = (worktree: Worktree, spec: CommitSpec) =>
  attempt("commit", () => {
    const { repository } = worktree;
    const id = repository.commit(repository.getTree(spec.tree), spec.message, {
      author: toSignature(spec.author),
      committer: toSignature(spec.committer),
      parents: [spec.parent],
    });
    repository.cleanupState();
    repository.setHeadDetached(repository.getCommit(id));
    return id;
  }).pipe(Effect.flatMap((id) => toSha("commit", id)));

/*
 * Lines Git writes around a conflict. `=======` alone is too common in prose to
 * count; it never appears without an opening or closing marker.
 */
const marker = /^(?:<{7}|>{7}|\|{7})(?: [^\r\n]*)?\r?$/gmu;

const markerCount = (text: string) => text.match(marker)?.length ?? 0;

const blobText = (repository: Repository, at: Sha, file: string) => {
  const blob = repository
    .getCommit(at)
    .tree()
    .getPath(file)
    ?.toObject(repository)
    .peelToBlob();
  return blob === undefined ? "" : new TextDecoder().decode(blob.content());
};

/**
 * Which of `paths` have more conflict markers on disk than at `base`, so a file
 * that legitimately contains marker-like lines is not mistaken for an
 * unresolved conflict.
 */
export const conflictMarkers = (
  { directory, repository }: Worktree,
  base: Sha,
  paths: readonly string[],
) =>
  attemptAsync("scan for conflict markers", async () => {
    const marked = await Promise.all(
      paths.map(async (file) => {
        const text = await fs
          .readFile(path.join(directory, file), "utf8")
          .catch((error: unknown) => {
            if (isMissing(error)) return "";
            throw error;
          });
        return markerCount(text) > markerCount(blobText(repository, base, file))
          ? [file]
          : [];
      }),
    );
    return marked.flat();
  });

/** Overwrite `paths` on disk with their content at `at`, or remove them. */
export const restorePaths = (
  { directory, repository }: Worktree,
  at: Sha,
  paths: readonly string[],
) =>
  attempt(`read tree at ${at}`, () => repository.getCommit(at).tree()).pipe(
    Effect.flatMap((tree) =>
      /*
       * Paths are restored one at a time, in order: removing a file can be
       * what makes room for a directory that a later path needs, so concurrent
       * writes could fail or leave a different tree on disk.
       */
      Effect.forEach(
        paths,
        (file) =>
          attemptAsync(`restore ${file}`, async () => {
            const target = path.join(directory, file);
            const blob = tree.getPath(file)?.toObject(repository).peelToBlob();
            if (blob === undefined) await fs.rm(target, { force: true });
            else {
              await fs.mkdir(path.dirname(target), { recursive: true });
              await fs.writeFile(target, blob.content());
            }
          }),
        { concurrency: 1, discard: true },
      ),
    ),
  );

/** Remove `paths` (files or directories) from `worktree` on disk. */
export const removePaths = (
  { directory }: Worktree,
  paths: readonly string[],
) =>
  Effect.forEach(
    paths,
    (file) =>
      attemptAsync(`remove ${file}`, () =>
        fs.rm(path.join(directory, file), { force: true, recursive: true }),
      ),
    { concurrency: 1, discard: true },
  );

/** The names of the repository's linked worktrees. */
export const worktreeNames = (repository: Repository) =>
  attempt("list worktrees", () => repository.worktrees());

/** Remove the linked worktree `name` and its files. */
export const removeWorktree = (repository: Repository, name: string) =>
  attempt(`remove worktree ${name}`, () => {
    if (!repository.worktrees().includes(name)) return;
    repository
      .findWorktree(name)
      .prune({ locked: true, valid: true, workingTree: true });
  });
