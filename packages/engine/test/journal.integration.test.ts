// Boundary exercise interrupted claims and missing markers on disk.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import * as BunServices from "@effect/platform-bun/BunServices";
import { Effect } from "effect";

import { claimRun } from "#src/state";
import { ConfigDigest, RunId } from "@carry/domain/identifiers";
import {
  journalDirectory,
  journalPath,
  runDirectory,
  runMarkerPath,
  worktreesDirectory,
} from "@carry/engine/files";

const run = RunId.make("first");
const claim = (state: string, digest: string) =>
  Effect.runPromise(
    claimRun(state, run, ConfigDigest.make(digest.repeat(64))).pipe(
      Effect.provide(BunServices.layer),
    ),
  );

for (const directory of [runDirectory, journalDirectory, worktreesDirectory]) {
  await test(`refuse unmarked state in ${directory.name}`, async (context) => {
    const state = await fs.mkdtemp(path.join(os.tmpdir(), "carry-claim-"));
    context.after(() => fs.rm(state, { force: true, recursive: true }));
    await claim(state, "a");
    await fs.mkdir(directory(state, run), { recursive: true });
    const file = path.join(directory(state, run), "existing");
    await fs.writeFile(file, "original");
    const marker = runMarkerPath(state, run);
    await fs.unlink(marker);
    await assert.rejects(claim(state, "b"), /missing configuration marker/u);
    await assert.rejects(fs.access(marker), { code: "ENOENT" });
    assert.equal(await fs.readFile(file, "utf8"), "original");
  });
}

await test("empty directories permit a pre-marker retry", async (context) => {
  const state = await fs.mkdtemp(path.join(os.tmpdir(), "carry-claim-"));
  context.after(() => fs.rm(state, { force: true, recursive: true }));
  await Promise.all(
    [runDirectory, journalDirectory].map((directory) =>
      fs.mkdir(directory(state, run), { recursive: true }),
    ),
  );
  assert.equal(await claim(state, "a"), journalPath(state, run));
  await assert.rejects(claim(state, "b"), /another configuration/u);
});
