/** Journal verdicts separately so replay restores the exact feedback. */
import { Activity } from "effect/workflow";

import { asGitFailure, RefreshError } from "#src/errors";
import type { RunContext } from "#src/run";

import { adoptRepair } from "./commit";
import type { AdoptInput } from "./commit";
import { Adoption, Turn } from "./state";
import { repairTurn } from "./turn";
import type { TurnInput } from "./turn";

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
