import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { after, test } from "node:test";

import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import * as BunServices from "@effect/platform-bun/BunServices";
import { Effect, Exit, Layer, Redacted, Schedule, Schema } from "effect";

import { CarryConfig } from "@carry/domain/config";
import { RunId } from "@carry/domain/identifiers";
import { refresh } from "@carry/engine/program";
import { RepairRetries, transientRetries } from "@carry/engine/repair-turn";
import { piAgent, piRuntime } from "@carry/pi/agent";
import {
  advanceUpstream,
  createRepositories,
  git,
  removeRepositories,
  writePatch,
} from "@carry/testing/fixture";

/* Carry's own Git processes must not read the developer's configuration. */
process.env["GIT_CONFIG_GLOBAL"] = "/dev/null";
process.env["GIT_CONFIG_NOSYSTEM"] = "1";

const repositories = await createRepositories();
after(() => removeRepositories(repositories));

const configure = () =>
  Schema.decodeUnknownSync(CarryConfig)({
    fork: { branch: "published", remote: repositories.fork },
    /* Nothing is published here, so a patch Carry cannot carry is dropped. */
    patches: [
      {
        branch: "patches/alpha",
        droppable: true,
        id: "alpha",
        /* An adaptation no check covers would go to review instead. */
        verify: [["sh", "-c", "true"]],
      },
    ],
    repair: { harness: "pi", model: "anthropic/faux" },
    upstream: { branch: "main", url: repositories.upstream },
    version: 1,
  });

/** Pi's faux provider as a runtime, with every request it was sent. */
const fauxRuntime = () => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const requests: Parameters<typeof models.streamSimple>[1][] = [];
  const runtime = {
    model: faux.getModel(),
    stream: (
      ...args: Parameters<typeof models.streamSimple>
    ): ReturnType<typeof models.streamSimple> => {
      requests.push(structuredClone(args[1]));
      return models.streamSimple(...args);
    },
  };
  return { faux, requests, runtime };
};

const repairRun = (runtime: ReturnType<typeof fauxRuntime>, run: string) =>
  Effect.runPromiseExit(
    refresh({
      /* Retries are immediate here; their spacing is not under test. */
      agent: Layer.merge(
        piAgent(runtime.runtime),
        Layer.succeed(RepairRetries, Schedule.spaced("1 millis")),
      ),
      config: configure(),
      repository: repositories.checkout,
      run: Schema.decodeUnknownSync(RunId)(run),
    }).pipe(Effect.provide(BunServices.layer)),
  );

const settled = async (
  runtime: ReturnType<typeof fauxRuntime>,
  run: string,
) => {
  const exit = await repairRun(runtime, run);
  if (Exit.isFailure(exit)) assert.fail(String(exit.cause));
  const [alpha] = exit.value.manifest.settlements;
  assert.ok(alpha !== undefined);
  return alpha;
};

/* The alpha patch rewrites a3, and so does upstream: alpha conflicts. */
const upstream = await git(repositories.upstreamWork, "rev-parse", "HEAD");
await writePatch(repositories, {
  base: upstream,
  branch: "patches/alpha",
  files: { "a.txt": "a1\na2\nalpha\n" },
  id: "alpha",
});
await advanceUpstream(repositories, "upstream: a3", {
  "a.txt": "a1\na2\nupstream\n",
});

await test("Pi repairs a conflict in durable turns", async () => {
  const pi = fauxRuntime();
  pi.faux.setResponses([
    fauxAssistantMessage(
      [
        fauxText("resolving a.txt"),
        fauxToolCall("write_file", {
          content: "a1\na2\nupstream alpha\n",
          path: "a.txt",
        }),
        fauxToolCall("write_file", { content: "x", path: "../escape.txt" }),
        fauxToolCall("run_checks", {}),
      ],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage([fauxToolCall("finish", { summary: "kept both" })], {
      stopReason: "toolUse",
    }),
  ]);
  const alpha = await settled(pi, "pi1");
  assert.ok(alpha._tag === "Adapted");
  assert.equal(alpha.summary, "kept both");
  assert.equal(
    await git(repositories.checkout, "show", `${alpha.commit}:a.txt`),
    "a1\na2\nupstream alpha",
  );
  assert.ok(!(await fs.readdir(repositories.root)).includes("escape.txt"));

  // The first request carries Carry's instructions, tools, and context.
  const [first, second] = pi.requests;
  assert.ok(first !== undefined && second !== undefined);
  const opening = JSON.stringify(first.messages);
  assert.match(opening, /You maintain one patch of a fork/u);
  assert.match(opening, /upstream: a3/u);
  assert.match(opening, /"name":"replace_in_file"/u);
  // The second turn resumed the journaled transcript, with every tool result.
  const results = second.messages.filter(
    (message) => message.role === "toolResult",
  );
  assert.deepEqual(
    results.map((result) => [result.toolName, result.isError]),
    [
      ["write_file", false],
      ["write_file", true],
      ["run_checks", false],
    ],
  );
  assert.match(JSON.stringify(results[1]), /outside the worktree/u);

  // Resuming the run replays both turns from the journal.
  assert.equal(pi.faux.state.callCount, 2);
  await settled(pi, "pi1");
  assert.equal(pi.faux.state.callCount, 2);
});

await test("a decline through Pi leaves the patch out", async () => {
  const pi = fauxRuntime();
  pi.faux.setResponses([
    fauxAssistantMessage(
      [fauxToolCall("decline", { reason: "upstream fixed it" })],
      { stopReason: "toolUse" },
    ),
  ]);
  const alpha = await settled(pi, "pi2");
  assert.ok(alpha._tag === "Dropped");
  assert.match(alpha.reason, /declined: upstream fixed it/u);
  assert.equal(pi.faux.state.callCount, 1);
});

await test("a provider outage fails the run unrecorded, and a rerun resumes", async () => {
  const pi = fauxRuntime();
  const failure = fauxAssistantMessage([], {
    errorMessage: "overloaded",
    stopReason: "error",
  });
  pi.faux.setResponses(
    Array.from({ length: transientRetries + 1 }, () => failure),
  );
  const outage = await repairRun(pi, "pi3");
  assert.ok(Exit.isFailure(outage));
  assert.match(String(outage.cause), /RunInterrupted/u);
  assert.equal(pi.faux.state.callCount, transientRetries + 1);

  /* The outage was not journaled: the same run asks the model again. */
  pi.faux.setResponses([
    fauxAssistantMessage(
      [fauxToolCall("decline", { reason: "upstream fixed it" })],
      { stopReason: "toolUse" },
    ),
  ]);
  const alpha = await settled(pi, "pi3");
  assert.ok(alpha._tag === "Dropped");
  assert.match(alpha.reason, /declined: upstream fixed it/u);
});

await test("a model Pi does not know is unavailable up front", async () => {
  const unknown = await Effect.runPromiseExit(
    piRuntime(
      { name: "no-such-model", provider: "anthropic" },
      Redacted.make("test"),
    ),
  );
  assert.ok(Exit.isFailure(unknown));
  assert.match(String(unknown.cause), /ModelUnavailable/u);
  const known = await Effect.runPromiseExit(
    piRuntime(
      { name: "claude-sonnet-4-5", provider: "anthropic" },
      Redacted.make("test"),
    ),
  );
  assert.ok(Exit.isSuccess(known));
});
