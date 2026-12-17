// Boundary the journal must survive a failed check and a new run.
/*
 * Checks and promotion against real repositories: a check that cannot start,
 * the check cache, repeated promotion, rewritten upstream history, and run
 * identity reuse.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import { Exit, Schema } from "effect";

import { Progress } from "@carry/engine/report";
import { repositoryTest, git, writePatch } from "@carry/testing/fixture";
import type { Repositories } from "@carry/testing/fixture";

import { harness, succeeded, tags } from "./harness";

const decodeProgress = Schema.decodeSync(Schema.fromJsonString(Progress));

const setup = async (repositories: Repositories) => {
  const { configure, fork, refreshed, promoteManifest, counter } =
    harness(repositories);
  const checkLog = path.join(repositories.root, "check.log");
  const checkScript = path.join(repositories.root, "check.sh");
  const checkConfig = configure({
    ...fork("pub-checks"),
    patches: [{ branch: "patches/chk", id: "chk", verify: [[checkScript]] }],
  });

  const upstream = await git(repositories.upstreamWork, "rev-parse", "HEAD");
  await writePatch(repositories, {
    base: upstream,
    branch: "patches/chk",
    files: { "e.txt": "chk\n" },
    id: "chk",
  });
  const install = () =>
    fs.writeFile(checkScript, `#!/bin/sh\necho ran >> '${checkLog}'\n`, {
      mode: 0o755,
    });
  const runChecks = (id: string) => refreshed(checkConfig, id);
  return {
    checkConfig,
    checkLog,
    configure,
    counter,
    fork,
    install,
    promoteManifest,
    refreshed,
    runChecks,
  };
};
const checked = async (repositories: Repositories) => {
  const fixture = await setup(repositories);
  await fixture.install();
  const { manifest } = succeeded(await fixture.runChecks("checks1"));
  return { ...fixture, manifest };
};

await repositoryTest(
  "a check that cannot start stops the run, and the run resumes once fixed",
  async (repositories) => {
    const { runChecks, install, checkLog } = await setup(repositories);
    const stopped = await runChecks("checks1");
    assert.ok(Exit.isFailure(stopped));
    assert.match(String(stopped.cause), /RunInterrupted/u);
    await install();
    const { manifest } = succeeded(await runChecks("checks1"));
    assert.deepEqual(tags(manifest), ["chk:Accepted"]);
    assert.equal(await fs.readFile(checkLog, "utf8"), "ran\n");
  },
);

await repositoryTest(
  "checks that passed on the same commit are not run again",
  async (repositories) => {
    const { counter, checkLog, runChecks } = await checked(repositories);
    const stack = await fs.readFile(counter, "utf8").catch(() => "");
    succeeded(await runChecks("checks2"));
    assert.equal(await fs.readFile(checkLog, "utf8"), "ran\n");
    assert.equal(await fs.readFile(counter, "utf8").catch(() => ""), stack);
  },
);

await repositoryTest(
  "a promotion interrupted after some refs moved can be repeated",
  async (repositories) => {
    const { runChecks, promoteManifest, checkConfig } =
      await checked(repositories);
    const { manifest } = succeeded(await runChecks("checks2"));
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
  },
);

await repositoryTest(
  "patches survive a rewritten upstream history",
  async (repositories) => {
    const {
      runChecks,
      promoteManifest,
      checkConfig,
      manifest: previous,
    } = await checked(repositories);
    succeeded(await promoteManifest(checkConfig, previous));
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
    const { manifest } = succeeded(await runChecks("rewrite1"));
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
  },
);

await repositoryTest(
  "a run identity is not reused under another configuration",
  async (repositories) => {
    const { refreshed, configure, fork, checkConfig } =
      await checked(repositories);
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
  },
);

await repositoryTest(
  "sandbox mode never reuses host checks or falls back to host execution",
  async (repositories) => {
    const { checkLog, checkConfig, refreshed } = await checked(repositories);
    /* The absolute script is outside the sandbox even with bwrap installed. */
    const result = await refreshed(
      {
        ...checkConfig,
        checks: { ...checkConfig.checks, sandbox: "bubblewrap" },
      },
      "isolated",
    );
    assert.ok(Exit.isFailure(result));
    assert.match(String(result.cause), /RunInterrupted/u);
    assert.equal(await fs.readFile(checkLog, "utf8"), "ran\n");
  },
);

await repositoryTest(
  "direct retry restores only the recorded predecessor after a partial push",
  async (repositories) => {
    const {
      checkConfig,
      manifest: first,
      promoteManifest,
      refreshed,
    } = await checked(repositories);
    const config = { ...checkConfig, retention: { backups: 1, runs: 10 } };
    const remote = (...args: string[]) => git(repositories.fork, ...args);
    await remote("update-ref", "refs/heads/pub-checks", first.upstream);
    const { manifest } = succeeded(await refreshed(config, "replacement"));
    assert.equal(manifest.previous, first.upstream);
    assert.deepEqual(tags(manifest), ["chk:Accepted"]);
    succeeded(await promoteManifest(config, manifest));
    const backups = () =>
      remote("for-each-ref", "--format=%(refname)", "refs/carry/backups/");
    const genuine = await backups();
    assert.ok(genuine.endsWith(first.upstream));
    const [settled] = manifest.settlements;
    assert.ok(settled?._tag === "Accepted");
    const { source } = settled;
    assert.ok(source !== manifest.candidate && source !== manifest.previous);
    const forged = await promoteManifest(config, {
      ...manifest,
      previous: source,
    });
    assert.ok(Exit.isFailure(forged));
    assert.match(String(forged.cause), /InvalidManifest/u);
    assert.equal(await backups(), genuine);

    // Publication landed but the backup update did not.
    await remote("update-ref", "-d", genuine);
    assert.equal(
      succeeded(await promoteManifest(config, manifest))._tag,
      "Promoted",
    );
    assert.equal(await remote("rev-parse", genuine), first.upstream);
    assert.equal(
      succeeded(await promoteManifest(config, manifest))._tag,
      "AlreadyPromoted",
    );
  },
);

await repositoryTest(
  "repeated promotion completes interrupted backup pruning",
  async (repositories) => {
    const { promoteManifest, checkConfig, manifest } =
      await checked(repositories);
    const config = { ...checkConfig, retention: { backups: 1, runs: 10 } };
    succeeded(await promoteManifest(config, manifest));
    const prefix = "refs/carry/backups/";
    const older = `${prefix}000000000001-${manifest.upstream}`;
    const newer = `${prefix}000000000002-${manifest.candidate}`;
    const remote = (...args: string[]) => git(repositories.fork, ...args);
    await remote("update-ref", older, manifest.upstream);
    await remote("update-ref", newer, manifest.candidate);
    const retry = succeeded(await promoteManifest(config, manifest));
    assert.equal(retry._tag, "Promoted");
    assert.equal(
      await remote("for-each-ref", "--format=%(refname)", prefix),
      newer,
    );
    assert.equal(
      succeeded(await promoteManifest(config, manifest))._tag,
      "AlreadyPromoted",
    );
  },
);
