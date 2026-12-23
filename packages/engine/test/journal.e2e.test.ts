// Boundary verify SQLite recovery and pruning in a disposable checkout.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import { Exit } from "effect";

import { configDigest } from "@carry/domain/config";
import { journalPath } from "@carry/engine/files";
import { repositoryTest } from "@carry/testing/fixture";

import { harness, runId, succeeded } from "./harness";
import { seed } from "./published";

await repositoryTest(
  "prune retires an identity and deletes its database",
  async (repositories) => {
    await seed(repositories);
    const { configure, refreshed } = harness(repositories);
    const config = configure({ retention: { runs: 1 } });
    const state = path.join(repositories.checkout, ".git", "carry");
    const first = journalPath(state, runId("first"));
    succeeded(await refreshed(config, "first"));
    await fs.access(first);
    const second = succeeded(await refreshed(config, "second"));
    await assert.rejects(fs.access(first), { code: "ENOENT" });
    await fs.access(journalPath(state, runId("second")));
    const retired = await refreshed(config, "first");
    assert.ok(Exit.isFailure(retired));
    assert.match(String(retired.cause), /already pruned/u);
    assert.deepEqual(
      succeeded(await refreshed(config, "second")).manifest,
      second.manifest,
    );
  },
);

await repositoryTest(
  "a digest-only marker resumes from the shared journal",
  async (repositories) => {
    await seed(repositories);
    const { configure, refreshed } = harness(repositories);
    const config = configure();
    const state = path.join(repositories.checkout, ".git", "carry");
    const first = succeeded(await refreshed(config, "legacy"));
    const database = journalPath(state, runId("legacy"));
    // Have Bun SQLite write the shared database that libSQL must replay.
    const { Database } = await import("bun:sqlite");
    const legacy = new Database(database);
    try {
      legacy.query("VACUUM INTO ?").run(journalPath(state));
    } finally {
      legacy.close();
    }
    await fs.unlink(database);
    await fs.writeFile(
      path.join(state, "runs", "legacy", "config"),
      configDigest(config),
    );
    assert.deepEqual(
      succeeded(await refreshed(config, "legacy")).manifest,
      first.manifest,
    );
    await assert.rejects(fs.access(database), { code: "ENOENT" });
  },
);
