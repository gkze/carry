/*
 * Environment failures inside a run: a fetch that cannot reach the network, a
 * check program that cannot start, a model provider that stays down. They say
 * nothing about the patches, so they must not be journaled as an outcome.
 *
 * A step that meets one reports it here and waits. The host races the run
 * against the report and stops the run when it arrives, so the step never
 * completes and nothing is journaled for it; repeating the same run replays
 * the completed steps and tries that one again. Without a host listening (a
 * step run on its own), the failure is a defect.
 */
import { Context, Deferred, Effect } from "effect";

export class Outage extends Context.Service<
  Outage,
  { readonly report: Deferred.Deferred<string> }
>()("@carry/engine/Outage") {}

/** Stop the run for an environment failure, journaling nothing. */
export const outage = (reason: string): Effect.Effect<never> =>
  Effect.serviceOption(Outage).pipe(
    Effect.flatMap((found) =>
      found._tag === "Some"
        ? Deferred.succeed(found.value.report, reason).pipe(
            Effect.andThen(Effect.never),
          )
        : Effect.die(new Error(reason)),
    ),
  );
