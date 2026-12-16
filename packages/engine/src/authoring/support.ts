/*
 * Building blocks shared by the authoring commands in `authoring.ts`: finding
 * a configured patch and the plan, reading local patch branches, fetching
 * upstream, and choosing the base a new patch branch starts on.
 */
import { Effect, Result } from "effect";

import { credentialOption, Credentials } from "#src/credentials";
import { AuthoringError } from "#src/errors";
import type { CarryConfig, Patch } from "@carry/domain/config";
import { branchRef as headRef } from "@carry/domain/identifiers";
import type { PatchId } from "@carry/domain/identifiers";
import { plan as planPatches } from "@carry/domain/plan";
import type { Plan } from "@carry/domain/plan";
import { fetchRef, target } from "@carry/git/refs";
import type { Repository } from "@carry/git/repository";

export { asGitFailure } from "#src/errors";
export { patchMessage } from "#src/messages";

export const fail = (reason: string) =>
  Effect.fail(new AuthoringError({ reason }));

export const planned = (config: CarryConfig) => {
  const result = planPatches(config.patches);
  return Result.isFailure(result)
    ? fail(`${result.failure.patch}: ${result.failure.detail}`)
    : Effect.succeed(result.success);
};

export const configured = (config: CarryConfig, id: PatchId) => {
  const patch = config.patches.find((entry) => entry.id === id);
  return patch === undefined
    ? fail(`no configured patch is named ${id}`)
    : Effect.succeed(patch);
};

export const branchRef = (patch: Patch) => headRef(patch.branch);

export const fetchUpstream = (repository: Repository, config: CarryConfig) =>
  Effect.gen(function* () {
    const credentials = credentialOption(yield* Credentials);
    const upstream = yield* fetchRef(repository, {
      ...(config.upstream.authenticate ? credentials : {}),
      into: "refs/carry/authoring/upstream",
      ref: headRef(config.upstream.branch),
      remote: config.upstream.url,
    });
    return (
      upstream ??
      (yield* fail(
        `${config.upstream.url} has no branch ${config.upstream.branch}`,
      ))
    );
  });

/** The local tip of each patch branch, or `undefined` when it is absent. */
export const localTip = (repository: Repository, patch: Patch) =>
  target(repository, branchRef(patch));

export interface BaseRequest {
  readonly config: CarryConfig;
  readonly patch: Patch;
  readonly plan: Plan;
  readonly repository: Repository;
}

/**
 * The commit a new branch for `patch` starts on: upstream for a patch without
 * dependencies, else the local tip of the dependency that already includes the
 * others.
 */
export const patchBase = ({ config, patch, plan, repository }: BaseRequest) =>
  Effect.gen(function* () {
    const dependencies = plan.closure.get(patch.id) ?? [];
    const last = dependencies.at(-1);
    if (last === undefined) return yield* fetchUpstream(repository, config);
    const dependency = yield* configured(config, last);
    const tip = yield* localTip(repository, dependency);
    if (tip === undefined)
      return yield* fail(`dependency branch ${dependency.branch} is absent`);
    const covered = new Set([last, ...(plan.closure.get(dependency.id) ?? [])]);
    const outside = dependencies.filter((id) => !covered.has(id));
    if (outside.length > 0)
      return yield* fail(
        `${dependency.branch} does not include ${outside.join(", ")}; ` +
          `make ${last} require them first`,
      );
    return tip;
  });
