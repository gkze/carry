import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";

import { Schema } from "effect";

import { StackManifest } from "@carry/domain/settlement";
import {
  createRepositories,
  git,
  removeRepositories,
  writePatch,
} from "@carry/testing/fixture";

import { annotations, escapeProperty, renderOutputs } from "../src/report";

/* Node supplies a custom promisify overload; its callback returns a handle. */
// oxlint-disable-next-line typescript/strict-void-return
const run = promisify(execFile);
const entry = path.join(import.meta.dirname, "../src/main.ts");

/** A failed child process's captured stream, or "" when it has none. */
const outputOf = (error: unknown, stream: "stderr" | "stdout") => {
  if (typeof error !== "object" || error === null || !(stream in error))
    return "";
  const value: unknown = Reflect.get(error, stream);
  return typeof value === "string" ? value : "";
};

const repositories = await createRepositories();
after(() => removeRepositories(repositories));

/** Parse `$GITHUB_OUTPUT` heredoc records. */
const parseOutputs = (text: string) => {
  const outputs = new Map<string, string>();
  const pattern = /^(?<name>[a-z]+)<<(?<end>\S+)\n(?<value>[^]*?)\n\k<end>$/gmu;
  for (const match of text.matchAll(pattern)) {
    const { name = "", value = "" } = match.groups ?? {};
    outputs.set(name, value);
  }
  return outputs;
};

const step = async (
  environment: Readonly<Record<string, string>>,
  checkout = repositories.checkout,
) => {
  const outputs = path.join(repositories.root, `outputs-${String(Date.now())}`);
  const summary = path.join(repositories.root, "summary.md");
  await fs.writeFile(outputs, "");
  const result = await run("bun", [entry], {
    env: {
      ...process.env,
      CARRY_CONFIG: ".carry/config.json",
      CARRY_REPOSITORY: checkout,
      GITHUB_GRAPHQL_URL: "https://api.github.com/graphql",
      GITHUB_OUTPUT: outputs,
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_RUN_ID: "100",
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_STEP_SUMMARY: summary,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      ...environment,
    },
  }).catch((error: unknown) => {
    const stdout = outputOf(error, "stdout");
    const stderr = outputOf(error, "stderr");
    assert.fail(`action failed: ${String(error)}\n${stdout}\n${stderr}`);
  });
  return {
    outputs: parseOutputs(await fs.readFile(outputs, "utf8")),
    stdout: result.stdout,
    summary: await fs.readFile(summary, "utf8").catch(() => ""),
  };
};

await test("the action refreshes and promotes via its environment", async () => {
  const upstream = await git(repositories.upstreamWork, "rev-parse", "HEAD");
  await writePatch(repositories, {
    base: upstream,
    branch: "patches/alpha",
    files: { "a.txt": "A1\na2\na3\n" },
    id: "alpha",
  });
  const config = JSON.stringify({
    fork: { branch: "published", remote: repositories.fork },
    patches: [{ branch: "patches/alpha", id: "alpha" }],
    upstream: { branch: "main", url: repositories.upstream },
    version: 1,
  });
  await fs.mkdir(path.join(repositories.checkout, ".carry"));
  await fs.writeFile(
    path.join(repositories.checkout, ".carry/config.json"),
    config,
  );
  const refreshed = await step({ CARRY_COMMAND: "refresh" });
  const candidate = refreshed.outputs.get("candidate");
  assert.match(candidate ?? "", /^[0-9a-f]{40}$/u);
  assert.equal(refreshed.outputs.get("run"), "100-1");
  assert.equal(refreshed.outputs.get("held"), "");
  assert.match(refreshed.summary, /\| alpha \| Accepted \|/u);

  const transfer = refreshed.outputs.get("transfer") ?? "";
  assert.match(transfer, /transfer\.git$/u);

  /* Atomic promotion is required by default, and a local fork cannot be. */
  const refused = await run("bun", [entry], {
    env: {
      ...process.env,
      CARRY_COMMAND: "promote",
      CARRY_CONFIG: ".carry/config.json",
      CARRY_MANIFEST: refreshed.outputs.get("manifest") ?? "",
      CARRY_REPOSITORY: repositories.checkout,
      GITHUB_GRAPHQL_URL: "https://api.github.com/graphql",
      GITHUB_OUTPUT: path.join(repositories.root, "refused-outputs"),
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_STEP_SUMMARY: path.join(repositories.root, "refused.md"),
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  }).then(
    () => assert.fail("expected a non-atomic promotion to be refused"),
    (error: unknown) => error,
  );
  assert.ok(refused instanceof Error && "stdout" in refused);
  assert.match(String(refused.stdout), /cannot be atomic/u);

  /* Promotion runs in a fresh clone, as a separate job would. */
  const fresh = path.join(repositories.root, "promote-checkout");
  await git(repositories.root, "clone", "--quiet", repositories.fork, fresh);
  await fs.mkdir(path.join(fresh, ".carry"));
  await fs.writeFile(path.join(fresh, ".carry/config.json"), config);
  const promoted = await step(
    {
      CARRY_COMMAND: "promote",
      CARRY_MANIFEST: refreshed.outputs.get("manifest") ?? "",
      CARRY_REQUIRE_ATOMIC: "false",
      CARRY_TOKEN: "not-a-real-token",
      CARRY_TRANSFER: transfer,
    },
    fresh,
  );
  assert.equal(promoted.outputs.get("promotion"), "Promoted");
  assert.equal(
    await git(repositories.fork, "rev-parse", "refs/heads/published"),
    candidate,
  );
  assert.doesNotMatch(promoted.stdout, /not-a-real-token/u);
});

await test("invalid inputs fail the step with one error annotation", async () => {
  const failed = await run("bun", [entry], {
    env: { ...process.env, CARRY_COMMAND: "promote" },
  }).then(
    () => assert.fail("expected the step to fail"),
    (error: unknown) => error,
  );
  assert.ok(failed instanceof Error && "stdout" in failed);
  assert.match(String(failed.stdout), /^::error title=Carry::invalid inputs/mu);
});

await test("reports escape workflow-command syntax", () => {
  assert.equal(escapeProperty("Held a: b,c"), "Held a%3A b%2Cc");
  const manifest = Schema.decodeUnknownSync(StackManifest)({
    candidate: "0".repeat(40),
    config: "digest",
    run: "r",
    settlements: [
      { _tag: "Dropped", patch: "alpha", reason: "100%\n::stop-commands::x" },
    ],
    stack: [],
    upstream: "0".repeat(40),
    version: 1,
  });
  const [line] = annotations(manifest);
  assert.equal(
    line,
    "::warning title=Dropped alpha::100%25%0A::stop-commands::x",
  );
  assert.equal(
    renderOutputs({ held: "a\nb" }, () => "END"),
    "held<<END\na\nb\nEND\n",
  );
});
