import { Duration, Effect } from "effect";

import type { CheckPolicy, Command } from "@carry/domain/config";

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
      if (name === "CARRY_WORKFLOW_TOKEN" || name === "CARRY_TURSO_AUTH_TOKEN")
        return [];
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

/** Mount system tools and the candidate. Never fall back to the host. */
export const checkLaunch = (
  policy: CheckPolicy,
  {
    directory,
    command,
  }: { readonly command: Command; readonly directory: string },
  source: Readonly<Record<string, string | undefined>>,
) => {
  const [program, ...args] = command;
  const env = commandEnvironment(policy, source);
  if (policy.sandbox === undefined) return { args, env, program };
  return {
    args: [
      "--unshare-all",
      "--die-with-parent",
      "--new-session",
      "--cap-drop",
      "ALL",
      "--ro-bind",
      "/usr",
      "/usr",
      ...["/bin", "/sbin", "/lib", "/lib64"].flatMap((path) => [
        "--ro-bind-try",
        path,
        path,
      ]),
      "--dev",
      "/dev",
      "--proc",
      "/proc",
      "--tmpfs",
      "/tmp",
      "--bind",
      directory,
      "/work",
      "--chdir",
      "/work",
      "--",
      ...command,
    ],
    env: {
      ...env,
      HOME: "/tmp",
      PATH: "/usr/local/bin:/usr/bin:/bin",
      TEMP: "/tmp",
      TMP: "/tmp",
      TMPDIR: "/tmp",
    },
    program: "/usr/bin/bwrap",
  };
};
