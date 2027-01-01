/* Shared setup for engine tests that drive real repositories. */
import assert from "node:assert/strict";
import path from "node:path";

import * as BunServices from "@effect/platform-bun/BunServices";
import { Cause, Effect, Exit, Layer, Result, Schema } from "effect";

import { CarryConfig } from "@carry/domain/config";
import type { CarryConfigInput } from "@carry/domain/config";
import { RunId } from "@carry/domain/identifiers";
import { plan } from "@carry/domain/plan";
import type {
  PromotionManifest,
  StackManifest,
} from "@carry/domain/settlement";
import { publish, refresh } from "@carry/engine/program";
import { direct, RefTransaction } from "@carry/engine/transaction";
import type { Repositories } from "@carry/testing/fixture";

export const runId = Schema.decodeSync(RunId);

export const tags = (manifest: StackManifest) =>
  manifest.settlements.map(({ _tag, patch }) => `${patch}:${_tag}`);

export const succeeded = <A, E>(exit: Exit.Exit<A, E>): A => {
  if (Exit.isFailure(exit)) assert.fail(Cause.pretty(exit.cause));
  return exit.value;
};

const run = <A, E>(effect: Effect.Effect<A, E, BunServices.BunServices>) =>
  Effect.runPromiseExit(effect.pipe(Effect.provide(BunServices.layer)));

/**
 * Configuration and helpers bound to one set of repositories. The stack check
 * appends to `counter`, so a test can observe whether it ran again.
 */
export const harness = (repositories: Repositories) => {
  const counter = path.join(repositories.root, "stack.log");
  const configure = (overrides: Partial<CarryConfigInput> = {}) =>
    Schema.decodeSync(CarryConfig)({
      fork: { branch: "published", remote: repositories.fork },
      patches: [
        { branch: "patches/alpha", id: "alpha" },
        { branch: "patches/beta", id: "beta", requires: ["alpha"] },
      ],
      upstream: { branch: "main", url: repositories.upstream },
      verify: [["sh", "-c", `echo stack >> '${counter}'`]],
      version: 1,
      ...overrides,
    });
  const promoteManifest = (
    config: CarryConfig,
    manifest: PromotionManifest,
    transfer?: string,
  ) => {
    const planned = plan(config.patches);
    assert.ok(Result.isSuccess(planned));
    const transaction = Layer.succeed(
      RefTransaction,
      direct({
        remote: repositories.fork,
        repository: repositories.checkout,
        scratch: "refs/carry/test/remote",
      }),
    );
    return run(
      publish(
        {
          config,
          manifest,
          plan: planned.success,
          repository: repositories.checkout,
          ...(transfer === undefined ? {} : { transfer }),
        },
        transaction,
      ),
    );
  };
  const fork = (branch: string) => ({
    fork: { branch, remote: repositories.fork },
  });
  const refreshed = (config: CarryConfig, id: string) =>
    run(refresh({ config, repository: repositories.checkout, run: runId(id) }));
  return { configure, counter, fork, promoteManifest, refreshed, run };
};
