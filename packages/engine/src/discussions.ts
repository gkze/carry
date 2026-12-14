import { Context } from "effect";
import type { Effect } from "effect";

import type { ContextSource } from "@carry/domain/repair";

/** An optional forge reader. Its response is recorded with the settlement. */
export class Discussions extends Context.Service<
  Discussions,
  {
    readonly read: (
      url: string,
      subjects: readonly string[],
    ) => Effect.Effect<ContextSource>;
  }
>()("@carry/engine/Discussions") {}
