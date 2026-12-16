/*
 * Path confinement for worktree operations and repair tools. A path is
 * resolved inside the worktree and refused if it leaves it or names `.git` in
 * any letter case at any depth. Reads may follow a symbolic link only to a
 * file inside the worktree; writes never go through one, and the final open
 * refuses a link that appears in between.
 */
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import { Effect, Option } from "effect";

import { acceptsPath, isGitName } from "./path";
import type { Access } from "./path";
import { isMissing } from "./repository";

export const problem = (message: string) => ({ problem: message });

export { isGitName } from "./path";

/** Whether a path relative to the real worktree root leaves it or names Git. */
const escapes = (inside: string) => {
  const components = inside.split(path.sep);
  return (
    components[0] === ".." ||
    path.isAbsolute(inside) ||
    components.some((component) => isGitName(component))
  );
};

/** Resolve the real path of a worktree root, or explain why it failed. */
export const resolveRoot = (root: string) =>
  Effect.tryPromise({
    catch: (cause) =>
      problem(
        `cannot resolve worktree root: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      ),
    try: () => fs.realpath(root),
  });

/** Whether a resolved path stays inside `realRoot` and outside `.git`. */
export const isInsideWorktree = (realRoot: string, realTarget: string) =>
  !escapes(path.relative(realRoot, realTarget));

const lstatOption = (target: string, label: string) =>
  Effect.tryPromise({
    catch: (cause) => cause,
    try: () => fs.lstat(target),
  }).pipe(
    Effect.map(Option.some),
    Effect.catchIf(isMissing, () => Effect.succeed(Option.none())),
    Effect.mapError((cause) =>
      problem(
        `cannot inspect ${label}: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      ),
    ),
  );

export type ConfinedEntry =
  | {
      readonly kind: "file";
      readonly realPath: string;
      readonly size: number;
      readonly symlink: boolean;
    }
  | {
      readonly kind: "directory";
      readonly realPath: string;
      readonly symlink: boolean;
    }
  | { readonly kind: "missing" }
  | { readonly kind: "other" }
  | { readonly kind: "outside" };

/**
 * Inspect `target` relative to `realRoot`. Symbolic links are resolved and
 * rejected when broken, cyclic, outside `realRoot`, or inside `.git`.
 */
export const inspectConfined = (
  realRoot: string,
  target: string,
  label: string,
) =>
  Effect.gen(function* () {
    const stat = yield* lstatOption(target, label);
    if (Option.isNone(stat)) return { kind: "missing" } satisfies ConfinedEntry;
    if (stat.value.isSymbolicLink()) {
      const real = yield* Effect.tryPromise(() => fs.realpath(target)).pipe(
        Effect.option,
      );
      if (Option.isNone(real) || !isInsideWorktree(realRoot, real.value))
        return { kind: "outside" } satisfies ConfinedEntry;
      const resolved = yield* lstatOption(real.value, label);
      if (Option.isNone(resolved))
        return { kind: "missing" } satisfies ConfinedEntry;
      if (resolved.value.isFile())
        return {
          kind: "file",
          realPath: real.value,
          size: resolved.value.size,
          symlink: true,
        } satisfies ConfinedEntry;
      if (resolved.value.isDirectory())
        return {
          kind: "directory",
          realPath: real.value,
          symlink: true,
        } satisfies ConfinedEntry;
      return { kind: "other" } satisfies ConfinedEntry;
    }
    if (stat.value.isFile())
      return {
        kind: "file",
        realPath: target,
        size: stat.value.size,
        symlink: false,
      } satisfies ConfinedEntry;
    if (stat.value.isDirectory())
      return {
        kind: "directory",
        realPath: target,
        symlink: false,
      } satisfies ConfinedEntry;
    return { kind: "other" } satisfies ConfinedEntry;
  });

/**
 * Resolve `requested` inside `root` for `access`, or explain why it is refused.
 * Every existing component is inspected without following links: a link is
 * refused on the way to a write, and followed for a read only when its real
 * target stays inside the worktree and outside `.git`.
 */
export const confine = (root: string, requested: string, access: Access) =>
  Effect.gen(function* () {
    const target = path.resolve(root, requested);
    const relative = path.relative(root, target);
    const components = relative === "" ? [] : relative.split(path.sep);
    if (
      path.isAbsolute(requested) ||
      path.isAbsolute(relative) ||
      !acceptsPath(requested.split(path.sep), access) ||
      !acceptsPath(components, access)
    )
      return yield* Effect.fail(
        problem(`${requested} is outside the worktree`),
      );
    const realRoot = yield* resolveRoot(root);
    // Unlinking a leaf link removes the link itself. Never follow a parent.
    const inspected =
      access === "remove" ? components.slice(0, -1) : components;
    const prefixes = inspected.map((_, index) =>
      path.join(root, ...components.slice(0, index + 1)),
    );
    yield* Effect.reduce(
      prefixes,
      () => true,
      (walking, current) =>
        walking
          ? Effect.gen(function* () {
              const stat = yield* lstatOption(current, requested);
              // An absent component ends the walk; other errors fail closed.
              if (Option.isNone(stat)) return false;
              if (stat.value.isSymbolicLink()) {
                if (access !== "read")
                  return yield* Effect.fail(
                    problem(`${requested} goes through a symbolic link`),
                  );
                const real = yield* Effect.tryPromise(() =>
                  fs.realpath(current),
                ).pipe(Effect.option);
                if (
                  Option.isNone(real) ||
                  !isInsideWorktree(realRoot, real.value)
                )
                  return yield* Effect.fail(
                    problem(`${requested} leaves the worktree`),
                  );
              }
              return true;
            })
          : Effect.succeed(false),
    );
    return target;
  });

/** Write a file, refusing a symbolic link that appeared since `confine`. */
export const writeNoFollow = async (
  target: string,
  content: string | Uint8Array,
) => {
  const handle = await fs.open(
    target,
    // oxlint-disable-next-line no-bitwise -- open(2) flags combine as a mask.
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_TRUNC |
      constants.O_NOFOLLOW,
  );
  try {
    await handle.writeFile(content);
  } finally {
    await handle.close();
  }
};
