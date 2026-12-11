/*
 * The repair agent a policy names: its harness runs each model turn on the
 * policy's model. The provider's API key comes from the host's environment,
 * never from the fork's configuration.
 *
 * The Pi harness is an optional dependency, loaded only when a policy names
 * it, so an installation without it serves every other policy.
 */
import { Effect, Layer } from "effect";

import type { RepairPolicy } from "@carry/domain/config";
import { effectAgent } from "@carry/engine/effect-agent";
import { ModelUnavailable } from "@carry/engine/errors";

import { apiKey, languageModel } from "./model";

const isMissingModule = (cause: unknown) => {
  const code =
    typeof cause === "object" && cause !== null && "code" in cause
      ? String(cause.code)
      : "";
  const message = cause instanceof Error ? cause.message : String(cause);
  return (
    code === "ERR_MODULE_NOT_FOUND" ||
    code === "MODULE_NOT_FOUND" ||
    message.includes("Cannot find package") ||
    message.includes("Cannot find module")
  );
};

const pi = (policy: RepairPolicy) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const key = yield* apiKey(policy);
      const { piAgent, piRuntime } = yield* Effect.tryPromise({
        catch: (cause) =>
          new ModelUnavailable({
            reason: isMissingModule(cause)
              ? "the pi harness is not installed; install Carry with its " +
                "optional dependencies"
              : `could not load the pi harness: ${
                  cause instanceof Error ? cause.message : String(cause)
                }`,
          }),
        try: () => import("@carry/pi/agent"),
      });
      return piAgent(yield* piRuntime(policy.model, key));
    }),
  );

const harnessLayer = {
  effect: (policy: RepairPolicy) =>
    effectAgent.pipe(Layer.provide(languageModel(policy))),
  pi,
} satisfies Record<RepairPolicy["harness"], (policy: RepairPolicy) => unknown>;

/** The agent for `policy`, failing early when its model is unavailable. */
export const repairAgent = (policy: RepairPolicy) =>
  harnessLayer[policy.harness](policy);
