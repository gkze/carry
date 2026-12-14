/*
 * Direct subprocess execution for dev workflows via Effect's
 * `ChildProcessSpawner`, never invoking a shell.
 */
import { Effect, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import type { CommandSpec } from "./check-plan";
import { CommandFailed } from "./errors";

const buildCommand = (spec: CommandSpec, stdio: "capture" | "inherit") =>
  ChildProcess.make(spec.program, [...spec.args], {
    ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }),
    ...(spec.env === undefined ? {} : { env: spec.env }),
    extendEnv: true,
    stderr: stdio === "inherit" ? "inherit" : "pipe",
    stdin: "inherit",
    stdout: stdio === "inherit" ? "inherit" : "pipe",
  });

const spawnFailure = (spec: CommandSpec, reason: string) =>
  new CommandFailed({ args: [...spec.args], program: spec.program, reason });

/** Run `spec` with inherited stdio and fail on any non-zero exit status. */
export const runStep = (spec: CommandSpec) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const handle = yield* spawner
        .spawn(buildCommand(spec, "inherit"))
        .pipe(Effect.mapError((cause) => spawnFailure(spec, cause.message)));
      const exitCode = yield* handle.exitCode.pipe(
        Effect.mapError((cause) => spawnFailure(spec, cause.message)),
      );
      const code = Number(exitCode);
      if (code !== 0)
        return yield* new CommandFailed({
          args: [...spec.args],
          exitCode: code,
          program: spec.program,
          reason: `${spec.label} exited with status ${String(code)}`,
        });
    }),
  );

/** Run `spec`, capture output, and fail on a non-zero exit status. */
export const captureStep = (spec: CommandSpec) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const handle = yield* spawner
        .spawn(buildCommand(spec, "capture"))
        .pipe(Effect.mapError((cause) => spawnFailure(spec, cause.message)));
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          handle.stdout.pipe(
            Stream.decodeText(),
            Stream.runFold(
              () => "",
              (acc, chunk) => acc + chunk,
            ),
          ),
          handle.stderr.pipe(
            Stream.decodeText(),
            Stream.runFold(
              () => "",
              (acc, chunk) => acc + chunk,
            ),
          ),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      ).pipe(Effect.mapError((cause) => spawnFailure(spec, cause.message)));
      const code = Number(exitCode);
      if (code !== 0) {
        const combined = [stdout.trim(), stderr.trim()]
          .filter((part) => part.length > 0)
          .join("\n");
        return yield* new CommandFailed({
          args: [...spec.args],
          exitCode: code,
          ...(combined.length > 0 ? { output: combined } : {}),
          program: spec.program,
          reason: `${spec.label} exited with status ${String(code)}`,
        });
      }
      return { stderr, stdout };
    }),
  );
