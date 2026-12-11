/*
 * Settlement and promotion against real repositories: regeneration, forged
 * manifests, drop rules, assembly fallbacks, and review proposals. Checks,
 * repeated promotion, and rewritten upstream history are in checks.test.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { after, test } from "node:test";

import { Exit, Schema } from "effect";

import { Sha } from "@carry/domain/identifiers";
import { refresh } from "@carry/engine/program";
import {
  advanceUpstream,
  createRepositories,
  git,
  removeRepositories,
  writePatch,
} from "@carry/testing/fixture";

import { harness, runId, succeeded, tags } from "./harness";
import { scripted } from "./model";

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

const regenerate = [
  {
    command: ["sh", "-c", String.raw`cat a.txt b.txt | tr '\n' ' ' > lock.txt`],
    paths: ["lock.txt"],
  },
];

const regenConfig = configure({
  ...fork("pub-regen"),
  patches: [{ branch: "patches/regen", id: "regen" }],
  regenerate,
});

/** The regeneration test's run, which the forgery test then tampers with. */
const regenRuns: Awaited<ReturnType<typeof refreshed>>[] = [];

await test("a conflict only in a regenerated path is regenerated and verified", async () => {
  const base = await advanceUpstream(repositories, "upstream: lock", {
    "lock.txt": "a1 a2 a3 b1 b2 b3 ",
  });
  await writePatch(repositories, {
    base,
    branch: "patches/regen",
    files: { "a.txt": "R1\na2\na3\n", "lock.txt": "R1 a2 a3 b1 b2 b3 " },
    id: "regen",
  });
  await advanceUpstream(repositories, "upstream: b3", {
    "b.txt": "b1\nb2\nU3\n",
    "lock.txt": "a1 a2 a3 b1 b2 U3 ",
  });
  const regenRun = await refreshed(regenConfig, "regen1");
  regenRuns.push(regenRun);
  const { manifest } = succeeded(regenRun);
  const [regen] = manifest.settlements;
  assert.ok(regen?._tag === "Accepted", JSON.stringify(regen));
  assert.deepEqual(regen.regenerated, ["lock.txt"]);
  assert.equal(
    await git(repositories.checkout, "show", `${manifest.candidate}:lock.txt`),
    "R1 a2 a3 b1 b2 U3",
  );
  const promoted = succeeded(await promoteManifest(regenConfig, manifest));
  assert.equal(promoted._tag, "Promoted");
});

await test("promotion rejects a forged upstream or forged content", async () => {
  const [regenRun] = regenRuns;
  assert.ok(regenRun !== undefined);
  const { manifest } = succeeded(regenRun);
  const [regen] = manifest.settlements;
  assert.ok(regen?._tag === "Accepted");
  const elsewhere = await git(
    repositories.checkout,
    "commit-tree",
    "-m",
    "not upstream",
    `${manifest.upstream}^{tree}`,
  );
  const forgedUpstream = await promoteManifest(regenConfig, {
    ...manifest,
    upstream: Schema.decodeUnknownSync(Sha)(elsewhere),
  });
  assert.ok(Exit.isFailure(forgedUpstream));
  assert.match(String(forgedUpstream.cause), /InvalidManifest/u);
  const forgedContent = await promoteManifest(regenConfig, {
    ...manifest,
    settlements: [{ ...regen, commit: manifest.upstream }],
  });
  assert.ok(Exit.isFailure(forgedContent));
  assert.match(String(forgedContent.cause), /InvalidManifest/u);
});

await test("a non-droppable patch fails the run when its dependency is dropped", async () => {
  const before = await git(repositories.upstreamWork, "rev-parse", "HEAD~1");
  const gamma = await writePatch(repositories, {
    base: before,
    branch: "patches/gamma",
    files: { "b.txt": "b1\nb2\ngamma\n" },
    id: "gamma",
  });
  await writePatch(repositories, {
    base: gamma,
    branch: "patches/delta",
    files: { "c.txt": "delta\n" },
    id: "delta",
  });
  const blocked = await refreshed(
    configure({
      ...fork("pub-blocked"),
      patches: [
        { branch: "patches/gamma", droppable: true, id: "gamma" },
        { branch: "patches/delta", id: "delta", requires: ["gamma"] },
      ],
    }),
    "blocked1",
  );
  assert.ok(Exit.isFailure(blocked));
  assert.match(String(blocked.cause), /PatchBlocked/u);
});

/** The two conflicting patches of the assembly test. */
const conflicting = (droppable: boolean) => [
  { branch: "patches/one", droppable, id: "one" },
  { branch: "patches/two", droppable, id: "two" },
];

await test("assembly leaves out a droppable patch that conflicts with the stack", async () => {
  const upstream = await git(repositories.upstreamWork, "rev-parse", "HEAD");
  for (const [id, text] of [
    ["one", "one\n"],
    ["two", "two\n"],
  ] as const)
    await writePatch(repositories, {
      base: upstream,
      branch: `patches/${id}`,
      files: { "d.txt": text },
      id,
    });
  const { manifest } = succeeded(
    await refreshed(
      configure({ ...fork("pub-assembly"), patches: conflicting(true) }),
      "assembly1",
    ),
  );
  assert.deepEqual(tags(manifest), ["one:Accepted", "two:Dropped"]);
  const failed = await refreshed(
    configure({ ...fork("pub-assembly"), patches: conflicting(false) }),
    "assembly2",
  );
  assert.ok(Exit.isFailure(failed));
  assert.match(String(failed.cause), /StackConflict/u);
});

await test("an adaptation outside the patch's paths awaits review", async () => {
  const before = await git(repositories.upstreamWork, "rev-parse", "HEAD");
  await writePatch(repositories, {
    base: before,
    branch: "patches/scope",
    files: { "a.txt": "a1\na2\nscope\n" },
    id: "scope",
  });
  await advanceUpstream(repositories, "upstream: a3", {
    "a.txt": "a1\na2\nupstream\n",
  });
  const model = scripted([
    {
      calls: [
        {
          name: "write_file",
          params: { content: "a1\na2\nupstream scope\n", path: "a.txt" },
        },
        { name: "write_file", params: { content: "x\n", path: "extra.txt" } },
        { name: "finish", params: { summary: "kept both, added a file" } },
      ],
    },
  ]);
  const config = configure({
    ...fork("pub-scope"),
    patches: [{ branch: "patches/scope", droppable: true, id: "scope" }],
    repair: { model: "anthropic/scripted" },
  });
  const { manifest } = succeeded(
    await run(
      refresh({
        agent: model.agent,
        config,
        repository: repositories.checkout,
        run: runId("scope1"),
      }),
    ),
  );
  const [scope] = manifest.settlements;
  assert.ok(scope?._tag === "Dropped");
  assert.match(scope.reason, /awaits review.*extra\.txt/u);
  assert.ok(scope.proposal !== undefined);
  const promoted = succeeded(await promoteManifest(config, manifest));
  assert.equal(promoted._tag, "Promoted");
  assert.equal(
    await git(repositories.fork, "rev-parse", "refs/heads/carry/review/scope"),
    scope.proposal,
  );
});

await test("strip removes configured paths after verification and promotes cleanly", async () => {
  await fs.mkdir(path.join(repositories.upstreamWork, ".github/workflows"), {
    recursive: true,
  });
  const before = await advanceUpstream(repositories, "upstream: add workflow", {
    ".github/workflows/ci.yml": "name: CI\n",
  });
  await writePatch(repositories, {
    base: before,
    branch: "patches/stripped",
    files: { "stripped.txt": "ok\n" },
    id: "stripped",
  });
  const config = configure({
    ...fork("pub-strip"),
    patches: [{ branch: "patches/stripped", id: "stripped" }],
    strip: [".github/workflows"],
    verify: [["test", "-f", ".github/workflows/ci.yml"]],
  });
  const { manifest } = succeeded(await refreshed(config, "strip1"));
  assert.deepEqual(tags(manifest), ["stripped:Accepted"]);
  const promoted = succeeded(await promoteManifest(config, manifest));
  assert.equal(promoted._tag, "Promoted");
  const files = await git(
    repositories.fork,
    "ls-tree",
    "-r",
    "--name-only",
    "refs/heads/pub-strip",
  );
  assert.ok(files.includes("stripped.txt"));
  assert.ok(!files.includes(".github/workflows/ci.yml"));
});

await test("subsumed patch skips commit without dropping dependents", async () => {
  const start = await advanceUpstream(repositories, "upstream: base", {
    "subsumed-base.txt": "0\n",
  });
  const absorbed = await writePatch(repositories, {
    base: start,
    branch: "patches/absorbed",
    files: { "absorbed.txt": "from patch\n" },
    id: "absorbed",
  });
  await writePatch(repositories, {
    base: absorbed,
    branch: "patches/after-absorbed",
    files: { "after.txt": "depends on absorbed\n" },
    id: "after-absorbed",
  });
  await advanceUpstream(repositories, "upstream: merges absorbed", {
    "absorbed.txt": "from patch\n",
  });
  const config = configure({
    ...fork("pub-subsumed"),
    patches: [
      { branch: "patches/absorbed", id: "absorbed" },
      {
        branch: "patches/after-absorbed",
        id: "after-absorbed",
        requires: ["absorbed"],
      },
    ],
  });
  const { manifest } = succeeded(await refreshed(config, "sub1"));
  assert.deepEqual(tags(manifest), [
    "absorbed:Subsumed",
    "after-absorbed:Accepted",
  ]);
  assert.deepEqual(
    manifest.stack.map(({ patch }) => patch),
    ["after-absorbed"],
  );
  const promoted = succeeded(await promoteManifest(config, manifest));
  assert.equal(promoted._tag, "Promoted");
});
