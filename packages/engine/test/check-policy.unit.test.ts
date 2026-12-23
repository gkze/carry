import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import {
  commandEnvironment,
  checkLaunch,
  withDeadline,
  timedOutStatus,
} from "#src/check-policy";

await test("checks see only inherited and explicitly allowed variables", () => {
  const env = commandEnvironment(
    {
      environment: [
        "CARRY_ALLOWED",
        "UNSET",
        "CARRY_TURSO_AUTH_TOKEN",
        "CARRY_WORKFLOW_TOKEN",
      ],
      timeoutMinutes: 1,
    },
    {
      CARRY_ALLOWED: "visible",
      CARRY_TOKEN: "forge-secret",
      CARRY_TURSO_AUTH_TOKEN: "journal-secret",
      CARRY_WORKFLOW_TOKEN: "private",
      PATH: "bin",
    },
  );
  assert.deepEqual(env, { CARRY_ALLOWED: "visible", PATH: "bin" });
});

await test("a stalled check is interrupted at the configured deadline", async () => {
  const program = Effect.gen(function* () {
    const child = yield* Effect.never.pipe(
      withDeadline({ environment: [], timeoutMinutes: 1 }),
      Effect.forkChild,
    );
    yield* TestClock.adjust("59 seconds");
    assert.equal(child.pollUnsafe(), undefined);
    yield* TestClock.adjust("1 second");
    const result = yield* Fiber.join(child);

    assert.equal(result.exitCode, timedOutStatus);
  });
  await Effect.runPromise(program.pipe(Effect.provide(TestClock.layer())));
});

await test("sandboxed checks isolate the worktree, network and host environment", () => {
  const policy = {
    environment: ["CI"],
    sandbox: "bubblewrap" as const,
    timeoutMinutes: 1,
  };
  const source = {
    CARRY_TOKEN: "secret",
    CI: "yes",
    HOME: "/home/private",
    PATH: "/host",
  };
  const command = ["tool", "a; b"] as const;
  const launch = checkLaunch(
    policy,
    { command, directory: "/repo/tree" },
    source,
  );
  assert.equal(launch.program, "/usr/bin/bwrap");
  assert.ok(launch.args.includes("--unshare-all"));
  assert.ok(launch.args.includes("--die-with-parent"));
  const bind = launch.args.indexOf("--bind");
  assert.deepEqual(launch.args.slice(bind, bind + 3), [
    "--bind",
    "/repo/tree",
    "/work",
  ]);
  assert.deepEqual(launch.args.slice(-3), ["--", ...command]);
  assert.equal(launch.env["CI"], "yes");
  assert.equal(launch.env["HOME"], "/tmp");
  assert.equal(launch.env["CARRY_TOKEN"], undefined);
  assert.equal(launch.env["PATH"]?.includes("/host"), false);
});
