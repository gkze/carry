/*
 * One step's work: run the requested command through the shared program and
 * report through annotations, the step summary, and step outputs.
 */
import { Effect } from "effect";

import { stepContext } from "./context";
import type { Inputs } from "./inputs";
import { executePromote } from "./promote";
import { executeRefresh } from "./refresh";

export const execute = (inputs: Inputs) =>
  Effect.gen(function* () {
    if (inputs.CARRY_COMMAND === "refresh")
      return yield* executeRefresh(yield* stepContext(inputs));
    return yield* executePromote(yield* stepContext(inputs));
  });
