/*
 * Configured checks and regeneration commands run as plain processes in a
 * candidate worktree. They run repository code, so they get a minimal
 * environment, a time limit, and bounded output. A command's failure is an
 * outcome the workflow settles; a command that cannot start is an outage (see
 * `outage.ts`), never journaled, so the run can be repeated once it is fixed.
 */
import { Duration, Effect, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import type { CheckPolicy, Command } from "@carry/domain/config";

import { outage } from "./outage";

/** Keep the end of a failing check's output, where its diagnosis usually is. */
export const outputLimit = 16_384;

/** The exit status recorded for a command killed at its time limit. */
export const timedOutStatus = 124;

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

/*
 * The variables a command inherits from Carry. Everything else, including
 * forge tokens, model keys, and the CI runner's command files, is withheld.
 */
const inherited = [
  "HOME",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "LOGNAME",
  "PATH",
  "SHELL",
  "TEMP",
  "TERM",
  "TMP",
  "TMPDIR",
  "TZ",
  "USER",
];

/** The environment a command runs with under `policy`. */
export const commandEnvironment = (
  policy: CheckPolicy,
  /*
   * The process environment is the source the allowlist filters: only the
   * inherited names and those the policy lists reach the child process.
   */
  // oxlint-disable-next-line node/no-process-env
  source: Readonly<Record<string, string | undefined>> = process.env,
) =>
  Object.fromEntries(
    [...inherited, ...policy.environment].flatMap((name) => {
      const value = source[name];
      return value === undefined ? [] : [[name, value] as const];
    }),
  );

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

const spawn = (policy: CheckPolicy, cwd: string, command: Command) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const [program, ...args] = command;
      /*
       * The spawner starts each command in its own process group and kills the
       * group when the scope closes, so a timeout ends grandchildren too.
       */
      const handle = yield* spawner.spawn(
        ChildProcess.make(program, args, {
          cwd,
          env: commandEnvironment(policy),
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
      return { _tag: "Exited", exitCode: Number(exitCode), output } as const;
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: Duration.minutes(policy.timeoutMinutes),
      orElse: () =>
        Effect.succeed({
          _tag: "Exited",
          exitCode: timedOutStatus,
          output: `killed after ${String(policy.timeoutMinutes)} minutes`,
        } as const),
    }),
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
  Effect.gen(function* () {
    for (const command of commands) {
      const outcome = yield* runCommand(policy, cwd, command);
      if (outcome._tag === "Unrunnable") return outcome;
      if (outcome.exitCode !== 0)
        return {
          _tag: "Failed",
          command,
          exitCode: outcome.exitCode,
          output: outcome.output,
        } satisfies Verification;
    }
    return { _tag: "Passed" } satisfies Verification;
  });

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
