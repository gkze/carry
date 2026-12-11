/*
 * Path confinement for the repair tools in `repair-tools.ts`. A path is
 * resolved inside the worktree and refused if it leaves it or names `.git` in
 * any letter case at any depth. Reads may follow a symbolic link only to a
 * file inside the worktree; writes never go through one, and the final open
 * refuses a link that appears in between.
 */
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import { Effect, Option } from "effect";

import { isMissing } from "@carry/git/repository";

export const problem = (message: string) => ({ problem: message });

/** Whether a path component names Git's directory, in any letter case. */
export const isGitName = (component: string) =>
  component.toLowerCase() === ".git";

type Access = "read" | "write";

/** Whether a path relative to the real worktree root leaves it or names Git. */
const escapes = (inside: string) => {
  const components = inside.split(path.sep);
  return (
    components[0] === ".." ||
    path.isAbsolute(inside) ||
    components.some((component) => isGitName(component))
  );
};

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
      components[0] === ".." ||
      components.some((component) => isGitName(component))
    )
      return yield* Effect.fail(
        problem(`${requested} is outside the worktree`),
      );
    const realRoot = yield* Effect.tryPromise({
      catch: (cause) =>
        problem(
          `cannot resolve worktree root: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        ),
      try: () => fs.realpath(root),
    });
    /* Each path from the first component down to the target. */
    const prefixes = components.map((_, index) =>
      path.join(root, ...components.slice(0, index + 1)),
    );
    for (const current of prefixes) {
      const stat = yield* Effect.tryPromise({
        catch: (cause) => cause,
        try: () => fs.lstat(current),
      }).pipe(
        Effect.map(Option.some),
        Effect.catchIf(isMissing, () => Effect.succeed(Option.none())),
        Effect.mapError((cause) =>
          problem(
            `cannot inspect ${requested}: ${
              cause instanceof Error ? cause.message : String(cause)
            }`,
          ),
        ),
      );
      /* An absent component ends the walk; non-ENOENT errors fail closed. */
      if (Option.isNone(stat)) break;
      if (stat.value.isSymbolicLink()) {
        if (access === "write")
          return yield* Effect.fail(
            problem(`${requested} goes through a symbolic link`),
          );
        const real = yield* Effect.tryPromise(() => fs.realpath(current)).pipe(
          Effect.option,
        );
        if (Option.isNone(real) || escapes(path.relative(realRoot, real.value)))
          return yield* Effect.fail(
            problem(`${requested} leaves the worktree`),
          );
      }
    }
    return target;
  });

/** Write a file, refusing a symbolic link that appeared since `confine`. */
export const writeNoFollow = async (target: string, content: string) => {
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
