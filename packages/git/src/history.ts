/* Reading commits: messages, authorship, parents, ranges, and changes. */
import type * as Es from "@gkze/carry-es-git";
import { createTwoFilesPatch } from "diff";
import { Effect, Stream } from "effect";

import type { Sha } from "@carry/domain/identifiers";

import { attempt, GitError, toSha, toSignature } from "./repository";
import type { Repository, SignatureInput } from "./repository";

export type Identity = SignatureInput;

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
const collect = (walk: Es.Revwalk) =>
  Stream.unfold(walk, (cursor) =>
    Effect.sync(() => {
      const next = cursor.next();
      return typeof next === "string" ? ([next, cursor] as const) : undefined;
    }),
  ).pipe(Stream.runCollect);

/** Commits reachable from `include` but not from `exclude`, newest first. */
export const range = (
  repository: Repository,
  include: readonly Sha[],
  exclude: readonly Sha[],
) =>
  attempt("walk history", () => {
    const walk = repository.revwalk();
    include.map((id) => walk.push(id));
    exclude.map((id) => walk.hide(id));
    return walk;
  }).pipe(
    Effect.flatMap(collect),
    Effect.flatMap((ids) =>
      Effect.all(ids.map((id) => toSha("walk history", id))),
    ),
  );

export type ParentOutcome =
  | { readonly _tag: "Parent"; readonly sha: Sha }
  | { readonly _tag: "Root" }
  | { readonly _tag: "Merge" };

/**
 * Only an absent object is recoverable. A non-commit or read failure
 * propagates.
 */
export const hasCommit = (repository: Repository, id: Sha) =>
  attempt(`check for commit ${id}`, () => repository.hasCommit(id));

/** Inspect the commit header without resolving its parents as revisions. */
export const singleParent = (
  repository: Repository,
  id: Sha,
): Effect.Effect<ParentOutcome, GitError> =>
  Effect.gen(function* () {
    const operation = `read the parent of ${id}`;
    const result = yield* attempt(operation, () => {
      const found = repository.getCommit(id);
      const count = found.parentCount();
      if (count === 0) return { _tag: "Root" } as const;
      if (count > 1) return { _tag: "Merge" } as const;
      return { _tag: "Parent", sha: found.parentId(0) } as const;
    });
    if (result._tag !== "Parent") return result;
    const sha = yield* toSha(operation, result.sha);
    return { _tag: "Parent", sha } as const;
  });

/** A commit's single parent; roots and merges fail with `GitError`. */
export const parent = (repository: Repository, id: Sha) =>
  Effect.gen(function* () {
    const outcome = yield* singleParent(repository, id);
    const operation = `read the parent of ${id}`;
    switch (outcome._tag) {
      case "Parent": {
        return outcome.sha;
      }
      case "Root": {
        return yield* new GitError({ operation, reason: "it has no parent" });
      }
      case "Merge": {
        return yield* new GitError({ operation, reason: "it is a merge" });
      }
    }
  });

const deltaPaths = (diff: Es.Diff) =>
  [...diff.deltas()].flatMap((delta) => {
    const filePath = delta.newFile().path() ?? delta.oldFile().path();
    return filePath === null ? [] : [filePath];
  });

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
  attempt(
    `compare ${ancestor} with ${descendant}`,
    () =>
      repository.graphDescendantOf(descendant, ancestor) ||
      ancestor === descendant,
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
    const scanned = yield* Effect.reduce(
      ids.slice(0, query.scan),
      () => ({ commits: [] as readonly UpstreamCommit[], truncated: false }),
      (state, id) => {
        if (state.truncated) return Effect.succeed(state);
        if (state.commits.length === query.limit)
          return Effect.succeed({ ...state, truncated: true });
        return Effect.gen(function* () {
          const from = yield* singleParent(repository, id);
          const paths =
            from._tag === "Parent"
              ? deltaPaths(yield* diffWithParent(repository, id, from.sha))
              : [];
          if (!paths.some((filePath) => wanted.has(filePath))) return state;
          const info = yield* commit(repository, id);
          return {
            commits: [
              ...state.commits,
              {
                commit: id,
                paths,
                subject: info.message.split("\n", 1)[0] ?? "",
              },
            ],
            truncated: false,
          };
        });
      },
    );
    return {
      commits: scanned.commits,
      complete: ids.length <= query.scan && !scanned.truncated,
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
      author: toSignature(spec.author),
      committer: toSignature(spec.committer),
      parents: [...spec.parents],
    }),
  ).pipe(Effect.flatMap((id) => toSha("commit", id)));

const regularMode = 0o10_0644;

/** Read only ordinary, non-executable UTF-8 files for structural checks. */
export const regularText = (repository: Repository, id: Sha, file: string) =>
  attempt(`read regular file ${file} at ${id}`, () => {
    const entry = repository.getCommit(id).tree().getPath(file);
    if (entry?.filemode() !== regularMode) return;
    const bytes = entry.toObject(repository).peelToBlob().content();
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes,
      );
    } catch {
      // Invalid UTF-8 cannot qualify for a structural repair.
      return "";
    }
  });
