// Boundary worktree confinement, process exit and disk locks need the OS.
/*
 * The guards that keep repository code and repair agents in their place: tool
 * confinement, the check runner's environment and limits, and the state
 * directory's lock and run identity.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import * as BunServices from "@effect/platform-bun/BunServices";
import { Effect, Exit, Option, Schema, Stream } from "effect";

import { timedOutStatus } from "#src/check-policy";
import { RepairToolkit, repairHandlers } from "#src/repair/tools";
import { claimRun, withStateLock } from "#src/state";
import { CheckEnvironment, outputLimit, runCommand } from "#src/verify";
import { ConfigDigest, RunId } from "@carry/domain/identifiers";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "carry guards "));
after(() => fs.rm(root, { force: true, recursive: true }));

const run = <A, E>(effect: Effect.Effect<A, E, BunServices.BunServices>) =>
  Effect.runPromise(effect.pipe(Effect.provide(BunServices.layer)));

const policy = { environment: [], timeoutMinutes: 1 };

/** Call one repair tool in `directory` and return its encoded result. */
const callTool = (
  directory: string,
  name: keyof typeof RepairToolkit.tools,
  params: Schema.Json,
) =>
  run(
    Effect.gen(function* () {
      const toolkit = yield* RepairToolkit.pipe(
        Effect.provide(repairHandlers({ checks: [], directory, policy })),
      );
      const stream = yield* toolkit.handle(name, params, "call");
      const last = yield* Stream.runLast(stream);
      return JSON.stringify(Option.getOrUndefined(last)?.encodedResult);
    }),
  );

await test("tools stay inside the worktree and out of .git", async () => {
  const worktree = path.join(root, "worktree");
  const outside = path.join(root, "outside");
  await fs.mkdir(path.join(worktree, "sub/.git"), { recursive: true });
  await fs.mkdir(path.join(worktree, ".git"), { recursive: true });
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "secret.txt"), "secret");
  await fs.writeFile(path.join(worktree, "inside.txt"), "inside");
  await fs.symlink(outside, path.join(worktree, "escape"));
  await fs.symlink(
    path.join(worktree, "inside.txt"),
    path.join(worktree, "alias.txt"),
  );

  const refused = [
    ["read_file", { path: "../outside/secret.txt" }],
    ["read_file", { path: "escape/secret.txt" }],
    ["read_file", { path: ".GIT/config" }],
    ["read_file", { path: "sub/.git/config" }],
    ["write_file", { content: "x", path: "escape/planted.txt" }],
    ["write_file", { content: "x", path: ".Git/hooks/pre-commit" }],
    ["write_file", { content: "x", path: "sub/.git/hooks/pre-commit" }],
    ["write_file", { content: "x", path: "alias.txt" }],
    ["write_file", { content: "x", path: "/tmp/absolute.txt" }],
  ] as const;
  for (const [name, params] of refused) {
    const result = await callTool(worktree, name, params);
    assert.match(
      result,
      /outside the worktree|leaves the worktree|symbolic link/u,
      `${name} ${JSON.stringify(params)} was allowed: ${result}`,
    );
  }
  await assert.rejects(fs.stat(path.join(outside, "planted.txt")));
  assert.equal(
    await fs.readFile(path.join(worktree, "inside.txt"), "utf8"),
    "inside",
  );

  /* A link that stays inside the worktree may be read. */
  assert.match(
    await callTool(worktree, "read_file", { path: "alias.txt" }),
    /inside/u,
  );
  assert.match(
    await callTool(worktree, "write_file", {
      content: "new",
      path: "dir/new.txt",
    }),
    /true|written/u,
  );
  assert.equal(
    await fs.readFile(path.join(worktree, "dir/new.txt"), "utf8"),
    "new",
  );
});

await test("the spawner passes only the filtered environment", async () => {
  const outcome = await run(
    runCommand({ environment: ["CARRY_ALLOWED"], timeoutMinutes: 1 }, root, [
      "/bin/sh",
      "-c",
      'echo "${CARRY_TOKEN:-none} $CARRY_ALLOWED ${HOME:-none}"',
    ]).pipe(
      Effect.provideService(CheckEnvironment, {
        CARRY_ALLOWED: "visible",
        CARRY_TOKEN: "forge-secret",
      }),
    ),
  );
  assert.ok(outcome._tag === "Exited");
  assert.match(outcome.output, /none visible none/u);
});

await test("checks are bounded in output and time", async () => {
  const loud = await run(
    runCommand(policy, root, [
      "sh",
      "-c",
      [
        String.raw`head -c 200000 /dev/zero | tr '\0' x`,
        "echo",
        "echo tail-marker",
        "exit 3",
      ].join("; "),
    ]),
  );
  assert.ok(loud._tag === "Exited");
  assert.equal(loud.exitCode, 3);
  assert.ok(loud.output.length <= outputLimit);
  assert.match(loud.output, /tail-marker/u);

  const started = Date.now();
  const slow = await run(
    runCommand({ environment: [], timeoutMinutes: 0.01 }, root, [
      "sleep",
      "30",
    ]),
  );
  assert.ok(slow._tag === "Exited");
  assert.equal(slow.exitCode, timedOutStatus);
  assert.ok(Date.now() - started < 20_000);

  const missing = await run(
    runCommand(policy, root, ["carry-no-such-program"]),
  );
  assert.equal(missing._tag, "Unrunnable");
});

await test("one process holds a state directory, and runs keep their policy", async () => {
  const state = path.join(root, "state");
  const inner = await Effect.runPromiseExit(
    withStateLock(state, withStateLock(state, Effect.void)),
  );
  assert.ok(Exit.isFailure(inner));
  assert.match(String(inner.cause), /StateConflict/u);

  const incomplete = `${String(process.pid)}:incomplete`;
  await fs.writeFile(path.join(state, "lock"), incomplete);
  assert.ok(
    Exit.isFailure(
      await Effect.runPromiseExit(withStateLock(state, Effect.void)),
    ),
  );
  assert.equal(await fs.readFile(path.join(state, "lock"), "utf8"), incomplete);

  /* A lock left by a process that exited is taken over. */
  await fs.writeFile(path.join(state, "lock"), "999999999");
  const stale = await Effect.runPromiseExit(withStateLock(state, Effect.void));
  assert.ok(Exit.isSuccess(stale));

  const run1 = Schema.decodeUnknownSync(RunId)("guarded");
  const claim = (digest: string) =>
    Effect.runPromiseExit(
      claimRun(state, run1, {
        config: ConfigDigest.make(digest.repeat(64)),
      }).pipe(Effect.provide(BunServices.layer)),
    );
  assert.ok(Exit.isSuccess(await claim("a")));
  assert.ok(Exit.isSuccess(await claim("a")));
  const reused = await claim("b");
  assert.ok(Exit.isFailure(reused));
  assert.match(String(reused.cause), /another configuration/u);
});
