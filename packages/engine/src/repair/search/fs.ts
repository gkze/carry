/*
 * Filesystem adapter for `search.ts`. Every scope passes through
 * `@carry/git/confine`, recursive traversal never follows symlinked directories
 * or enters `.git`, and every file read is bounded and refuses unexpected
 * symlinks with `O_NOFOLLOW`. No subprocesses are spawned.
 */
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";

import {
  confine,
  inspectConfined,
  isGitName,
  isInsideWorktree,
  problem,
  resolveRoot,
} from "@carry/git/confine";

import { searchText } from "./search";
import type { SearchEntry, SearchLimits, SearchTree } from "./types";

export interface WorktreeSearchInput {
  readonly caseSensitive?: boolean;
  readonly limits?: SearchLimits;
  readonly maxResults?: number;
  readonly path?: string;
  readonly query: string;
}

const io = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    catch: (cause) =>
      problem(cause instanceof Error ? cause.message : String(cause)),
    try: run,
  });

const toPosixRelative = (root: string, target: string) => {
  const relative = path.relative(root, target);
  return relative === "" ? "" : relative.split(path.sep).join("/");
};

const readIntoBuffer = async (
  handle: fs.FileHandle,
  buffer: Buffer,
  offset: number,
): Promise<number> => {
  if (offset >= buffer.length) return offset;
  const { bytesRead } = await handle.read(
    buffer,
    offset,
    buffer.length - offset,
    offset,
  );
  return bytesRead === 0
    ? offset
    : readIntoBuffer(handle, buffer, offset + bytesRead);
};

const readBoundedNoFollow = async (target: string, limit: number) => {
  const handle = await fs.open(
    target,
    // oxlint-disable-next-line no-bitwise -- open(2) flags combine as a mask.
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const buffer = Buffer.allocUnsafe(limit + 1);
    const offset = await readIntoBuffer(handle, buffer, 0);
    return new Uint8Array(buffer.buffer, buffer.byteOffset, offset);
  } finally {
    await handle.close();
  }
};

const splitParent = (relativePath: string) => {
  const slash = relativePath.lastIndexOf("/");
  return slash === -1
    ? { name: relativePath, parent: "" }
    : {
        name: relativePath.slice(slash + 1),
        parent: relativePath.slice(0, slash),
      };
};

interface RealPathCheck {
  readonly isRootScope: boolean;
  readonly label: string;
  readonly realRoot: string;
  readonly symlink: boolean;
  readonly target: string;
}

const resolveVerifiedRealPath = (check: RealPathCheck) => {
  if (!check.isRootScope || check.symlink) return Effect.succeed(check.target);
  return io(() => fs.realpath(check.target)).pipe(
    Effect.flatMap((real) =>
      isInsideWorktree(check.realRoot, real)
        ? Effect.succeed(real)
        : Effect.fail(problem(`${check.label} leaves the worktree`)),
    ),
  );
};

interface FsContext {
  readonly realPaths: Map<string, string>;
  readonly realRoot: string;
  readonly scope: string;
  readonly target: string;
}

const inspectPath = (
  context: FsContext,
  relativePath: string,
  allowDirectorySymlink = false,
) =>
  Effect.gen(function* () {
    const isRootScope = relativePath === context.scope;
    const label = relativePath === "" ? "." : relativePath;
    const resolvedTarget = isRootScope
      ? ({ kind: "target", target: context.target } as const)
      : (() => {
          const { name, parent } = splitParent(relativePath);
          if (isGitName(name)) return { kind: "skip" } as const;
          const parentReal = context.realPaths.get(parent);
          return parentReal === undefined
            ? ({ kind: "missing-parent" } as const)
            : ({
                kind: "target",
                target: path.join(parentReal, name),
              } as const);
        })();
    if (resolvedTarget.kind === "skip")
      return { kind: "skip" } satisfies SearchEntry;
    if (resolvedTarget.kind === "missing-parent")
      return yield* Effect.fail(problem(`cannot resolve parent for ${label}`));
    const entryTarget = resolvedTarget.target;
    const inspected = yield* inspectConfined(
      context.realRoot,
      entryTarget,
      label,
    );
    if (inspected.kind === "missing")
      return { kind: "missing" } satisfies SearchEntry;
    if (inspected.kind === "outside" || inspected.kind === "other")
      return { kind: "skip" } satisfies SearchEntry;
    if (
      inspected.kind === "directory" &&
      inspected.symlink &&
      !allowDirectorySymlink
    )
      return { kind: "skip" } satisfies SearchEntry;
    const real = yield* resolveVerifiedRealPath({
      isRootScope,
      label,
      realRoot: context.realRoot,
      symlink: inspected.symlink,
      target: inspected.realPath,
    });
    context.realPaths.set(relativePath, real);
    if (inspected.kind === "directory")
      return { kind: "directory" } satisfies SearchEntry;
    return { kind: "file", size: inspected.size } satisfies SearchEntry;
  });

/** Run a confined, bounded deterministic text search in `directory`. */
export const searchWorktree = (directory: string, input: WorktreeSearchInput) =>
  Effect.gen(function* () {
    const requested =
      input.path === undefined || input.path === "" ? "." : input.path;
    const target = yield* confine(directory, requested, "read");
    const realRoot = yield* resolveRoot(directory);
    const scope = toPosixRelative(directory, target);
    const context: FsContext = {
      realPaths: new Map<string, string>(),
      realRoot,
      scope,
      target,
    };

    const tree: SearchTree = {
      inspect: (relativePath, allowDirectorySymlink) =>
        inspectPath(context, relativePath, allowDirectorySymlink),
      list: (relativePath) => {
        const dirReal = context.realPaths.get(relativePath);
        if (dirReal === undefined)
          return Effect.fail(
            problem(`cannot list ${relativePath === "" ? "." : relativePath}`),
          );
        return io(() => fs.readdir(dirReal)).pipe(
          Effect.map((names) => names.filter((name) => !isGitName(name))),
        );
      },
      readBytes: (relativePath, maxBytes) => {
        const fileReal = context.realPaths.get(relativePath);
        if (fileReal === undefined)
          return Effect.fail(problem(`cannot read ${relativePath}`));
        return io(() => readBoundedNoFollow(fileReal, maxBytes));
      },
    };

    return yield* searchText(tree, {
      ...(input.caseSensitive === undefined
        ? {}
        : { caseSensitive: input.caseSensitive }),
      ...(input.limits === undefined ? {} : { limits: input.limits }),
      ...(input.maxResults === undefined
        ? {}
        : { maxResults: input.maxResults }),
      query: input.query,
      scope,
    });
  });
