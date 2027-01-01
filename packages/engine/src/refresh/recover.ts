import { Effect } from "effect";

import { StackRejected } from "#src/errors";
import { settlePatch } from "#src/patch-flow";
import { recoveryAllowed } from "#src/recovery-policy";
import type { RunContext, RefreshPayload } from "#src/run";
import type { Command, Patch } from "@carry/domain/config";
import type { Plan } from "@carry/domain/plan";
import type { Settlement } from "@carry/domain/settlement";

import { assembleActivity, captureActivity } from "./activities";
import { isolateActivity } from "./isolate";

export const startStack = (payload: RefreshPayload, plan: Plan) =>
  Effect.gen(function* () {
    const capture = yield* captureActivity(payload, plan);
    if (
      payload.failed !== undefined &&
      (payload.config.repair?.downstream === undefined ||
        !recoveryAllowed(payload.failed, capture))
    )
      return yield* new StackRejected({
        command: ["recover"],
        exitCode: 1,
        output: "Stale, recursive or unconfigured downstream recovery",
      });
    return capture;
  });
const timeoutStatus = 124;
interface Probe {
  readonly commands: readonly Command[];
  readonly workflows?: readonly [string];
}

// Only replay checks selected by the control branch. Never execute log data.
const selection = (
  context: RunContext,
  failure: StackRejected,
): Probe | undefined => {
  const { config, failed } = context.payload;
  const commands = [
    ...config.verify,
    ...(failed === undefined ? [] : (config.repair?.downstream ?? [])),
  ];
  const command = commands.find(
    (item) => JSON.stringify(item) === JSON.stringify(failure.command),
  );
  if (command !== undefined) return { commands: [command] };
  const [kind, file] = failure.command;
  if (
    kind === "workflow" &&
    file !== undefined &&
    config.workflows?.verify.includes(file) === true
  )
    return { commands: [], workflows: [file] };
  return undefined;
};

const withProbe = (patch: Patch, probe: Probe): Patch => ({
  ...patch,
  verify: [...patch.verify, ...probe.commands],
  ...(probe.workflows === undefined
    ? {}
    : {
        workflows: {
          verify: [probe.workflows[0], ...(patch.workflows?.verify ?? [])],
        },
      }),
});

const retry = (
  context: RunContext,
  plan: Plan,
  {
    entries,
    failure,
  }: { entries: readonly Settlement[]; failure: StackRejected },
) =>
  Effect.gen(function* () {
    const probe = selection(context, failure);
    if (probe === undefined || failure.exitCode >= timeoutStatus)
      return entries;
    const [owner] = yield* isolateActivity(context, entries, {
      ...probe,
      exitCode: failure.exitCode,
    });
    if (owner === undefined) return entries;
    const affected = plan.order.filter(
      ({ id }) =>
        id === owner || plan.closure.get(id)?.includes(owner) === true,
    );
    const updated = yield* Effect.reduce(
      affected,
      (): ReadonlyMap<Settlement["patch"], Settlement> | undefined =>
        new Map(entries.map((entry) => [entry.patch, entry])),
      (settled, patch) =>
        settled === undefined
          ? Effect.undefined
          : settlePatch(
              { ...context, phase: "stack/" },
              {
                dependencies: plan.closure.get(patch.id) ?? [],
                patch: patch.id === owner ? withProbe(patch, probe) : patch,
                settled,
              },
            ).pipe(
              Effect.map((result) =>
                patch.id === owner && result._tag !== "Adapted"
                  ? undefined
                  : new Map([...settled, [patch.id, result] as const]),
              ),
            ),
    );
    return updated === undefined
      ? entries
      : entries.map((entry) => updated.get(entry.patch) ?? entry);
  });

export const finishStack = (
  context: RunContext,
  plan: Plan,
  entries: readonly Settlement[],
) =>
  Effect.gen(function* () {
    if (
      context.payload.config.repair?.stack !== true &&
      context.payload.failed === undefined
    )
      return yield* assembleActivity(context, plan, entries);
    const first = yield* assembleActivity(
      { ...context, phase: "probe" },
      plan,
      entries,
    ).pipe(Effect.catchTag("StackRejected", Effect.succeed));
    if ("candidate" in first) return first;
    if (context.payload.failed !== undefined && first.command[0] === "recover")
      return yield* first;
    const next = yield* retry(context, plan, { entries, failure: first }).pipe(
      Effect.catchTag("PatchBlocked", () => Effect.succeed(entries)),
    );
    return yield* assembleActivity(context, plan, next);
  });
