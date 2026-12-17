/*
 * What every command needs before it runs: the loaded configuration, the
 * state directory override, and the credentials for fetches and pushes.
 */
import path from "node:path";

import { Effect } from "effect";
import type { Layer } from "effect";

import { anonymous, fromToken } from "@carry/engine/credentials";
import type { Credentials } from "@carry/engine/credentials";
import { loadConfig } from "@carry/engine/files";
import type { Loaded } from "@carry/engine/files";
import { githubWorkflow } from "@carry/github/workflows";

import type { Inputs } from "./inputs";

/** The decoded inputs of the named command. */
export type CommandInputs<Command extends Inputs["CARRY_COMMAND"]> = Extract<
  Inputs,
  { readonly CARRY_COMMAND: Command }
>;

/** The decoded inputs of one command and what they resolve to. */
export interface StepContext<Given extends Inputs> {
  readonly verifier: typeof githubWorkflow;
  readonly credentials: Layer.Layer<Credentials>;
  readonly inputs: Given;
  readonly loaded: Loaded;
  readonly state: { readonly state?: string };
}

/** Load the configuration and resolve the inputs that every command shares. */
export const stepContext = <Given extends Inputs>(inputs: Given) =>
  Effect.gen(function* () {
    const loaded = yield* loadConfig(
      path.resolve(inputs.CARRY_REPOSITORY, inputs.CARRY_CONFIG),
    );
    const context: StepContext<Given> = {
      credentials:
        inputs.CARRY_TOKEN === undefined
          ? anonymous
          : fromToken(inputs.CARRY_TOKEN),
      inputs,
      loaded,
      state:
        inputs.CARRY_STATE === undefined ? {} : { state: inputs.CARRY_STATE },
      verifier: githubWorkflow,
    };
    return context;
  });
