/*
 * Configured checks and regeneration commands run as plain processes in a
 * candidate worktree. They run repository code, so they get a minimal
 * environment, a time limit, and bounded output. A command's failure is an
 * outcome the workflow settles; a command that cannot start is an outage (see
 * `outage.ts`), never journaled, so the run can be repeated once it is fixed.
 */
import { Context, Duration, Effect, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import type { CheckPolicy, Command } from "@carry/domain/config";

import { checkLaunch, withDeadline } from "./check-policy";
import { outage } from "./outage";
import { WorkflowChecks } from "./workflows";
import type { WorkflowRequest } from "./workflows";

export const verifyWorkflow = (input: WorkflowRequest) =>
  WorkflowChecks.pipe(
    Effect.flatMap((check) => check(input)),
    Effect.matchEffect({ onFailure: outage, onSuccess: Effect.succeed }),
  );

/** Keep the end of a failing check's output, where its diagnosis usually is. */
export const outputLimit = 16_384;

/** How long a killed command may take to exit before it is killed hard. */
const graceSeconds = 10;

export type Verification =
  | { readonly _tag: "Passed" }
  | {
      readonly _tag: "Failed";
      readonly command: Command;
      readonly exitCode: number;
      readonly output: string;
    };

/** A command that could not be started at all. */
export interface Unrunnable {
  readonly _tag: "Unrunnable";
  readonly command: Command;
  readonly reason: string;
}

/** A lone low surrogate left at the start of a cut string is dropped. */
const lowSurrogate = /^[\uDC00-\uDFFF]/u;

/** Append `chunk` and keep only the last `outputLimit` characters. */
const keepTail = (kept: string, chunk: string) => {
  const joined = kept + chunk;
  return joined.length <= outputLimit
    ? joined
    : joined.slice(-outputLimit).replace(lowSurrogate, "");
};

type Outcome =
  | {
      readonly _tag: "Exited";
      readonly exitCode: number;
      readonly output: string;
    }
  | Unrunnable;

/** Environment source for child processes, before policy filtering. */
export const CheckEnvironment = Context.Reference<
  Readonly<Record<string, string | undefined>>
>("@carry/engine/CheckEnvironment", {
  /* The process adapter reads the host environment only at this boundary. */
  // oxlint-disable-next-line node/no-process-env
  defaultValue: () => process.env,
});

const spawn = (policy: CheckPolicy, cwd: string, command: Command) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const { program, args, env } = checkLaunch(
        policy,
        { command, directory: cwd },
        yield* CheckEnvironment,
      );
      /*
       * The spawner starts each command in its own process group and kills the
       * group when the scope closes, so a timeout ends grandchildren too.
       */
      const handle = yield* spawner.spawn(
        ChildProcess.make(program, args, {
          cwd,
          env,
          extendEnv: false,
          forceKillAfter: Duration.seconds(graceSeconds),
          stdin: "ignore",
        }),
      );
      const [output, exitCode] = yield* Effect.all(
        [
          handle.all.pipe(
            Stream.decodeText(),
            Stream.runFold(() => "", keepTail),
          ),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      if (
        policy.sandbox === "bubblewrap" &&
        exitCode !== 0 &&
        output.startsWith("bwrap:")
      )
        return { _tag: "Unrunnable", command, reason: output } as const;
      return { _tag: "Exited", exitCode: Number(exitCode), output } as const;
    }),
  ).pipe(
    withDeadline(policy),
    Effect.catchTag("PlatformError", (cause) =>
      Effect.succeed({
        _tag: "Unrunnable",
        command,
        reason: cause.message,
      } satisfies Outcome),
    ),
  );

/**
 * Run one command. A command that cannot start is returned as `Unrunnable`; see
 * {@link verify} for the workflow's treatment of it.
 */
export const runCommand = (
  policy: CheckPolicy,
  cwd: string,
  command: Command,
): Effect.Effect<Outcome, never, ChildProcessSpawner.ChildProcessSpawner> =>
  spawn(policy, cwd, command);

/**
 * Run `commands` in order, stopping at the first that fails or cannot start.
 * Unrunnable commands are reported, not judged.
 */
export const verifyOrUnrunnable = (
  policy: CheckPolicy,
  cwd: string,
  commands: readonly Command[],
) =>
  Effect.reduce(
    commands,
    (): Unrunnable | Verification => ({ _tag: "Passed" }),
    (state, command) =>
      state._tag === "Passed"
        ? runCommand(policy, cwd, command).pipe(
            Effect.map((outcome): Unrunnable | Verification => {
              if (outcome._tag === "Unrunnable") return outcome;
              return outcome.exitCode === 0
                ? { _tag: "Passed" }
                : {
                    _tag: "Failed",
                    command,
                    exitCode: outcome.exitCode,
                    output: outcome.output,
                  };
            }),
          )
        : Effect.succeed(state),
  );

/** A command that cannot start: an outage the journal does not record. */
export const cannotRun = ({ command, reason }: Unrunnable) =>
  outage(`cannot run ${command.join(" ")}: ${reason}`);

/**
 * Run `commands` in order inside a workflow step. A command that cannot start
 * (a missing program, an unreadable directory) is an outage: the run stops
 * without journaling an outcome, so repeating it after fixing the environment
 * runs the checks instead of replaying a false failure.
 */
export const verify = (
  policy: CheckPolicy,
  cwd: string,
  commands: readonly Command[],
) =>
  verifyOrUnrunnable(policy, cwd, commands).pipe(
    Effect.flatMap((result) =>
      result._tag === "Unrunnable" ? cannotRun(result) : Effect.succeed(result),
    ),
  );
