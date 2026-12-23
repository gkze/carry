/** Journal verdicts separately so replay restores the exact feedback. */
import { Effect, Schema } from "effect";
import { Activity } from "effect/workflow";

import { asGitFailure, RefreshError } from "#src/errors";
import type { RunContext } from "#src/run";
import { open } from "@carry/git/repository";
import { snapshotMarkers } from "@carry/git/worktree";

import { adoptRepair } from "./commit";
import type { AdoptInput } from "./commit";
import type { NeedsRepair } from "./state";
import { Adoption, Turn } from "./state";
import { repairTurn } from "./turn";
import type { TurnInput } from "./turn";

/** Only marker-bearing files can earn extra turns, even on a no-op reply. */
export const conflictBaseline = (
  context: RunContext,
  needs: NeedsRepair,
  patch: TurnInput["patch"],
) => {
  const { failure, base, snapshot } = needs;
  if (failure._tag !== "Conflict") return Effect.succeed([]);
  return Activity.make({
    error: RefreshError,
    execute: asGitFailure(
      open(context.payload.repository).pipe(
        Effect.flatMap((repository) =>
          snapshotMarkers(repository, snapshot, { base, paths: failure.paths }),
        ),
      ),
    ),
    name: `${context.phase ?? ""}markers/${patch.id}`,
    success: Schema.Array(Schema.String),
  });
};

export const takeTurn = (
  context: RunContext,
  number: number,
  input: TurnInput,
) =>
  Activity.make({
    error: RefreshError,
    execute: asGitFailure(repairTurn(context, input)),
    name: `${context.phase ?? ""}repair/${input.patch.id}/${String(number)}`,
    success: Turn,
  });

export const submit = (
  context: RunContext,
  number: number,
  input: AdoptInput,
) =>
  Activity.make({
    error: RefreshError,
    execute: asGitFailure(adoptRepair(context, input)),
    name: `${context.phase ?? ""}adopt/${input.patch.id}/${String(number)}`,
    success: Adoption,
  });
