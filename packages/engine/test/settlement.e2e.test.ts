// Boundary replay and promotion must agree on actual Git trees.
/* Drop rules, assembly fallbacks and review against real repositories. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import { Exit } from "effect";

import { refresh } from "@carry/engine/program";
import {
  advanceUpstream,
  repositoryTest,
  git,
  writePatch,
} from "@carry/testing/fixture";

import { harness, runId, succeeded, tags } from "./harness";
import { scripted } from "./model";

await repositoryTest(
  "a non-droppable patch fails the run when its dependency is dropped",
  async (repositories) => {
    const { configure, fork, refreshed } = harness(repositories);
    const before = await git(repositories.upstreamWork, "rev-parse", "HEAD");
    await advanceUpstream(repositories, "upstream: b3", {
      "b.txt": "b1\nb2\nU3\n",
    });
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
  },
);

/** The two conflicting patches of the assembly test. */
const conflicting = (droppable: boolean) => [
  { branch: "patches/one", droppable, id: "one" },
  { branch: "patches/two", droppable, id: "two" },
];

await repositoryTest(
  "assembly leaves out a droppable patch that conflicts with the stack",
  async (repositories) => {
    const { configure, fork, refreshed } = harness(repositories);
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
  },
);

await repositoryTest(
  "an adaptation outside the patch's paths awaits review",
  async (repositories) => {
    const { configure, fork, run, promoteManifest } = harness(repositories);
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
      await git(
        repositories.fork,
        "rev-parse",
        "refs/heads/carry/review/scope",
      ),
      scope.proposal,
    );
    assert.equal(
      await git(
        repositories.fork,
        "rev-parse",
        "refs/heads/carry/review-base/scope",
      ),
      await git(repositories.fork, "rev-parse", `${scope.proposal}^`),
    );
  },
);

await repositoryTest(
  "strip removes configured paths after verification and promotes cleanly",
  async (repositories) => {
    const { configure, fork, refreshed, promoteManifest } =
      harness(repositories);
    await fs.mkdir(path.join(repositories.upstreamWork, ".github/workflows"), {
      recursive: true,
    });
    const before = await advanceUpstream(
      repositories,
      "upstream: add workflow",
      { ".github/workflows/ci.yml": "name: CI\n" },
    );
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
  },
);

await repositoryTest(
  "subsumed patch skips commit without dropping dependents",
  async (repositories) => {
    const { configure, fork, refreshed, promoteManifest } =
      harness(repositories);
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
  },
);
