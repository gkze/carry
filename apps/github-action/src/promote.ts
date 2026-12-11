/*
 * The `promote` command: publish a refreshed stack through the selected
 * transaction and report the promotion through step outputs.
 */
import path from "node:path";

import { Effect } from "effect";

import { loadManifest } from "@carry/engine/files";
import { publish } from "@carry/engine/program";
import { selectTransaction } from "@carry/github/select";

import type { CommandInputs, StepContext } from "./context";
import { renderOutputs } from "./report";
import { append, delimiter } from "./step-files";

export const executePromote = ({
  credentials,
  inputs,
  loaded,
  state,
}: StepContext<CommandInputs<"promote">>) =>
  Effect.gen(function* () {
    const manifest = yield* loadManifest(path.resolve(inputs.CARRY_MANIFEST));
    const transaction = yield* selectTransaction({
      endpoint: inputs.GITHUB_GRAPHQL_URL,
      remote: loaded.config.fork.remote,
      repository: inputs.CARRY_REPOSITORY,
      requireAtomic: inputs.CARRY_REQUIRE_ATOMIC,
      run: manifest.run,
      serverUrl: inputs.GITHUB_SERVER_URL,
      ...(inputs.CARRY_TOKEN === undefined
        ? {}
        : { token: inputs.CARRY_TOKEN }),
    });
    const promotion = yield* publish(
      {
        ...loaded,
        manifest,
        repository: inputs.CARRY_REPOSITORY,
        ...state,
        ...(inputs.CARRY_TRANSFER === undefined
          ? {}
          : { transfer: path.resolve(inputs.CARRY_TRANSFER) }),
      },
      transaction,
      credentials,
    );
    yield* append(
      inputs.GITHUB_OUTPUT,
      renderOutputs(
        {
          candidate: promotion.candidate,
          guarantee:
            promotion._tag === "Promoted" ? promotion.guarantee : "unchanged",
          promotion: promotion._tag,
        },
        delimiter,
      ),
    );
  });
