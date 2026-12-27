import { Effect } from "effect";

import type { CarryConfig, Patch } from "@carry/domain/config";
import type { Sha } from "@carry/domain/identifiers";
import { changedPaths, diffPaths, regularText } from "@carry/git/history";
import type { Repository } from "@carry/git/repository";

import { permitsJsonRepair } from "./json-repair";
import { inScope } from "./replay";

/**
 * Recompute from immutable trees on both sides of the promotion boundary.
 * Explicit rules keep constraining a path after its first accepted repair.
 */
export const outsideScope = ({
  repository,
  config,
  patch,
  source,
  base,
  commit,
}: {
  readonly repository: Repository;
  readonly config: CarryConfig;
  readonly patch: Patch;
  readonly source: Sha;
  readonly base: Sha;
  readonly commit: Sha;
}) =>
  Effect.gen(function* () {
    const allowed = yield* changedPaths(repository, source);
    const changed = yield* diffPaths(repository, base, commit);
    const outside: string[] = [];
    for (const file of changed) {
      const rules = patch.jsonRepairs?.filter((rule) => rule.path === file);
      if (rules === undefined || rules.length === 0) {
        if (!inScope(allowed, config.regenerate, file)) outside.push(file);
      } else {
        const before = yield* regularText(repository, base, file);
        const after = yield* regularText(repository, commit, file);
        if (
          patch.verify.length === 0 ||
          before === undefined ||
          after === undefined ||
          !rules.some((rule) => permitsJsonRepair(rule, before, after))
        )
          outside.push(file);
      }
    }
    return outside;
  });

/**
 * Why an adapted revision must wait for human review rather than ship directly,
 * or `undefined` when it is permitted to ship. Enforced identically during
 * repair adoption and zero-trust promotion verification.
 */
export const adaptationReviewReason = (
  config: Pick<CarryConfig, "verify" | "workflows">,
  patch: Pick<Patch, "sensitive" | "verify" | "workflows">,
  outside: readonly string[],
): string | undefined => {
  if (outside.length > 0) {
    const files = outside.join(", ");
    return `the adaptation changes paths the patch does not: ${files}`;
  }
  if (
    patch.verify.length === 0 &&
    config.verify.length === 0 &&
    patch.workflows === undefined &&
    config.workflows === undefined
  )
    return "no configured check covers the adaptation";
  if (patch.sensitive) return "the patch is sensitive";
  return undefined;
};
