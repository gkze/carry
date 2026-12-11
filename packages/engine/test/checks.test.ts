/*
 * Checks and promotion against real repositories: a check that cannot start,
 * the check cache, repeated promotion, rewritten upstream history, and run
 * identity reuse.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { after, test } from "node:test";

import { Exit, Schema } from "effect";

import { refresh } from "@carry/engine/program";
import {
  createRepositories,
  git,
  removeRepositories,
  writePatch,
} from "@carry/testing/fixture";

import { harness, runId, succeeded, tags } from "./harness";

process.env["GIT_CONFIG_GLOBAL"] = "/dev/null";
process.env["GIT_CONFIG_NOSYSTEM"] = "1";

const repositories = await createRepositories();
const counter = path.join(repositories.root, "stack.log");
after(() => removeRepositories(repositories));
const { configure, promoteManifest, run } = harness(repositories, counter);

const fork = (branch: string) => ({
  fork: { branch, remote: repositories.fork },
});

const refreshed = (config: ReturnType<typeof configure>, id: string) =>
  run(refresh({ config, repository: repositories.checkout, run: runId(id) }));

/** The part of a run's progress file that this file checks. */
const decodeProgress = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ upstreamRewritten: Schema.optionalKey(Schema.Boolean) }),
  ),
);

const checkLog = path.join(repositories.root, "check.log");
const checkScript = path.join(repositories.root, "check.sh");
const checkConfig = configure({
  ...fork("pub-checks"),
  patches: [{ branch: "patches/chk", id: "chk", verify: [[checkScript]] }],
});

await test("a check that cannot start stops the run, and the run resumes once fixed", async () => {
  const upstream = await git(repositories.upstreamWork, "rev-parse", "HEAD");
  await writePatch(repositories, {
    base: upstream,
    branch: "patches/chk",
    files: { "e.txt": "chk\n" },
    id: "chk",
  });
  const stopped = await refreshed(checkConfig, "checks1");
  assert.ok(Exit.isFailure(stopped));
  assert.match(String(stopped.cause), /RunInterrupted/u);
  await fs.writeFile(checkScript, `#!/bin/sh\necho ran >> '${checkLog}'\n`, {
    mode: 0o755,
  });
  const { manifest } = succeeded(await refreshed(checkConfig, "checks1"));
  assert.deepEqual(tags(manifest), ["chk:Accepted"]);
  assert.equal(await fs.readFile(checkLog, "utf8"), "ran\n");
});

await test("checks that passed on the same commit are not run again", async () => {
  const stack = await fs.readFile(counter, "utf8").catch(() => "");
  succeeded(await refreshed(checkConfig, "checks2"));
  assert.equal(await fs.readFile(checkLog, "utf8"), "ran\n");
  assert.equal(await fs.readFile(counter, "utf8").catch(() => ""), stack);
});

await test("a promotion interrupted after some refs moved can be repeated", async () => {
  const { manifest } = succeeded(await refreshed(checkConfig, "checks2"));
  assert.equal(
    succeeded(await promoteManifest(checkConfig, manifest))._tag,
    "Promoted",
  );
  /* As if the published branch's update was lost after the patch branch's. */
  await git(repositories.fork, "update-ref", "-d", "refs/heads/pub-checks");
  const repeated = succeeded(await promoteManifest(checkConfig, manifest));
  assert.equal(repeated._tag, "Promoted");
  assert.equal(
    await git(repositories.fork, "rev-parse", "refs/heads/pub-checks"),
    manifest.candidate,
  );
  assert.equal(
    succeeded(await promoteManifest(checkConfig, manifest))._tag,
    "AlreadyPromoted",
  );
});

await test("patches survive a rewritten upstream history", async () => {
  await git(
    repositories.upstreamWork,
    "commit",
    "--quiet",
    "--amend",
    "-m",
    "upstream: a3, rewritten",
  );
  await git(
    repositories.upstreamWork,
    "push",
    "--quiet",
    "--force",
    "origin",
    "main",
  );
  const { manifest } = succeeded(await refreshed(checkConfig, "rewrite1"));
  assert.deepEqual(tags(manifest), ["chk:Accepted"]);
  const progress = decodeProgress(
    await fs.readFile(
      path.join(
        repositories.checkout,
        ".git/carry/runs/rewrite1/progress.json",
      ),
      "utf8",
    ),
  );
  assert.equal(progress.upstreamRewritten, true);
  assert.equal(
    succeeded(await promoteManifest(checkConfig, manifest))._tag,
    "Promoted",
  );
});

await test("a run identity is not reused under another configuration", async () => {
  const reused = await refreshed(
    configure({
      ...fork("pub-checks"),
      patches: checkConfig.patches,
      verify: [],
    }),
    "checks1",
  );
  assert.ok(Exit.isFailure(reused));
  assert.match(String(reused.cause), /StateConflict/u);
});
