/* Reading commits: messages, authorship, parents, ranges, and changes. */
import { createTwoFilesPatch } from "diff";
import { Effect } from "effect";
import type * as Es from "es-git";

import type { Sha } from "@carry/domain/identifiers";

import { attempt, GitError, toSha } from "./repository";
import type { Repository } from "./repository";

export interface Identity {
  readonly email: string;
  readonly name: string;
  /** Seconds since the epoch. libgit2 bindings do not expose the offset. */
  readonly timestamp: number;
}

export interface CommitInfo {
  readonly author: Identity;
  readonly committer: Identity;
  readonly id: Sha;
  readonly message: string;
  readonly treeId: string;
}

const identity = ({ email, name, timestamp }: Es.Signature): Identity => ({
  email,
  name,
  timestamp,
});

/** A commit's message, authorship, and tree. */
export const commit = (repository: Repository, id: Sha) =>
  attempt(`read ${id}`, () => {
    const found = repository.getCommit(id);
    return {
      author: identity(found.author()),
      committer: identity(found.committer()),
      id,
      message: found.message(),
      treeId: found.treeId(),
    } satisfies CommitInfo;
  });

/** Collect a revision walk, newest first. */
const collect = (walk: Es.Revwalk) => {
  const ids: string[] = [];
  for (let next = walk.next(); typeof next === "string"; next = walk.next())
    ids.push(next);
  return ids;
};

/** Commits reachable from `include` but not from `exclude`, newest first. */
export const range = (
  repository: Repository,
  include: readonly Sha[],
  exclude: readonly Sha[],
) =>
  attempt("walk history", () => {
    const walk = repository.revwalk();
    for (const id of include) walk.push(id);
    for (const id of exclude) walk.hide(id);
    return collect(walk);
  }).pipe(
    Effect.flatMap((ids) =>
      Effect.all(ids.map((id) => toSha("walk history", id))),
    ),
  );

/**
 * A commit's single parent. Roots and merges are rejected: a commit whose walk,
 * excluding its first parent, reaches more than itself has another.
 */
export const parent = (repository: Repository, id: Sha) =>
  Effect.gen(function* () {
    const operation = `read the parent of ${id}`;
    const first = yield* attempt(operation, () =>
      repository.revparseSingle(`${id}^1`),
    ).pipe(Effect.flatMap((value) => toSha(operation, value)));
    const own = yield* range(repository, [id], [first]);
    if (own.length !== 1)
      return yield* new GitError({ operation, reason: "it is a merge" });
    return first;
  });

const deltaPaths = (diff: Es.Diff) => {
  const paths: string[] = [];
  for (const delta of diff.deltas()) {
    const path = delta.newFile().path() ?? delta.oldFile().path();
    if (path !== null) paths.push(path);
  }
  return paths;
};

const diffWithParent = (repository: Repository, id: Sha, from: Sha) =>
  attempt(`diff ${id}`, () =>
    repository.diffTreeToTree(
      repository.getCommit(from).tree(),
      repository.getCommit(id).tree(),
    ),
  );

/** Whether `ancestor` is `descendant` or reachable from it. */
export const isAncestor = (
  repository: Repository,
  ancestor: Sha,
  descendant: Sha,
) =>
  attempt(`compare ${ancestor} with ${descendant}`, () =>
    ancestor === descendant
      ? true
      : repository.getMergeBase(ancestor, descendant) === ancestor,
  ).pipe(
    Effect.catchIf(
      (error) => error.reason.toLowerCase().includes("no merge base"),
      () => Effect.succeed(false),
    ),
  );

/** Paths that differ between two commits' trees. */
export const diffPaths = (repository: Repository, from: Sha, to: Sha) =>
  diffWithParent(repository, to, from).pipe(Effect.map(deltaPaths));

/** Paths a single-parent commit changes. */
export const changedPaths = (repository: Repository, id: Sha) =>
  parent(repository, id).pipe(
    Effect.flatMap((from) => diffWithParent(repository, id, from)),
    Effect.map(deltaPaths),
  );

/** A file in a tree: absent, binary, or its text. */
const fileText = (repository: Repository, tree: Es.Tree, file: string) => {
  const blob = tree.getPath(file)?.toObject(repository).peelToBlob();
  if (blob === undefined) return { _tag: "Absent" } as const;
  return blob.isBinary()
    ? ({ _tag: "Binary" } as const)
    : ({
        _tag: "Text",
        text: new TextDecoder().decode(blob.content()),
      } as const);
};

/**
 * A single-parent commit's change as a unified diff. jsdiff renders it from
 * both sides of each changed file, because the libgit2 bindings print diffs
 * without line origins.
 */
export const showPatch = (repository: Repository, id: Sha) =>
  Effect.gen(function* () {
    const from = yield* parent(repository, id);
    const diff = yield* diffWithParent(repository, id, from);
    return yield* attempt(`print ${id}`, () => {
      const before = repository.getCommit(from).tree();
      const after = repository.getCommit(id).tree();
      return deltaPaths(diff)
        .map((file) => {
          const old = fileText(repository, before, file);
          const updated = fileText(repository, after, file);
          if (old._tag === "Binary" || updated._tag === "Binary")
            return `Binary files a/${file} and b/${file} differ\n`;
          return createTwoFilesPatch(
            old._tag === "Absent" ? "/dev/null" : `a/${file}`,
            updated._tag === "Absent" ? "/dev/null" : `b/${file}`,
            old._tag === "Text" ? old.text : "",
            updated._tag === "Text" ? updated.text : "",
          );
        })
        .join("");
    });
  });

export interface UpstreamCommit {
  readonly commit: Sha;
  readonly paths: readonly string[];
  readonly subject: string;
}

export interface Touching {
  readonly from: Sha;
  /** The most matching commits to return. */
  readonly limit: number;
  readonly paths: readonly string[];
  /** The most commits to inspect before stopping. */
  readonly scan: number;
  readonly to: Sha;
}

/**
 * Single-parent commits in `from..to` that change any of `paths`, newest first.
 * `complete` is false when the scan or result bound stopped early.
 */
export const commitsTouching = (repository: Repository, query: Touching) =>
  Effect.gen(function* () {
    const wanted = new Set(query.paths);
    const ids = yield* range(repository, [query.to], [query.from]);
    const found: UpstreamCommit[] = [];
    for (const id of ids.slice(0, query.scan)) {
      if (found.length === query.limit) break;
      const from = yield* parent(repository, id).pipe(
        Effect.map((value) => ({ _tag: "Single" as const, value })),
        Effect.catchIf(
          (error) =>
            error.reason === "it is a merge" ||
            error.reason.toLowerCase().includes("does not exist"),
          () => Effect.succeed({ _tag: "Skip" as const }),
        ),
      );
      const paths =
        from._tag === "Single"
          ? deltaPaths(yield* diffWithParent(repository, id, from.value))
          : [];
      if (paths.some((path) => wanted.has(path))) {
        const info = yield* commit(repository, id);
        found.push({
          commit: id,
          paths,
          subject: info.message.split("\n", 1)[0] ?? "",
        });
      }
    }
    return {
      commits: found,
      complete: ids.length <= query.scan && found.length < query.limit,
    };
  });

export interface NewCommit {
  readonly author: Identity;
  readonly committer: Identity;
  readonly message: string;
  readonly parents: readonly Sha[];
  readonly tree: string;
}

/** Write a commit object without moving any ref or HEAD. */
export const createCommit = (repository: Repository, spec: NewCommit) =>
  attempt("commit", () =>
    repository.commit(repository.getTree(spec.tree), spec.message, {
      author: {
        email: spec.author.email,
        name: spec.author.name,
        timeOptions: { offset: 0, timestamp: spec.author.timestamp },
      },
      committer: {
        email: spec.committer.email,
        name: spec.committer.name,
        timeOptions: { offset: 0, timestamp: spec.committer.timestamp },
      },
      parents: [...spec.parents],
    }),
  ).pipe(Effect.flatMap((id) => toSha("commit", id)));
