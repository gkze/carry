import { Duration, Effect } from "effect";

import type { CheckPolicy } from "@carry/domain/config";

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
  source: Readonly<Record<string, string | undefined>>,
) =>
  Object.fromEntries(
    [...inherited, ...policy.environment].flatMap((name) => {
      const value = source[name];
      return value === undefined ? [] : [[name, value] as const];
    }),
  );

/** The exit status recorded for a command killed at its time limit. */
export const timedOutStatus = 124;

/** Apply the same deadline to spawning, output collection and exit. */
export const withDeadline = (policy: CheckPolicy) =>
  Effect.timeoutOrElse({
    duration: Duration.minutes(policy.timeoutMinutes),
    orElse: () =>
      Effect.succeed({
        _tag: "Exited",
        exitCode: timedOutStatus,
        output: `killed after ${String(policy.timeoutMinutes)} minutes`,
      } as const),
  });
