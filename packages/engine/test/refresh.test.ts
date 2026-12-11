import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { after, test } from "node:test";

import { Exit } from "effect";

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

/* Carry's own Git processes must not read the developer's configuration. */
process.env["GIT_CONFIG_GLOBAL"] = "/dev/null";
process.env["GIT_CONFIG_NOSYSTEM"] = "1";

const repositories = await createRepositories();
const counter = path.join(repositories.root, "checks.log");
after(() => removeRepositories(repositories));
const { configure, promoteManifest, run } = harness(repositories, counter);

await test("refresh accepts, promotes, and resumes a run durably", async () => {
  const upstream = await git(repositories.upstreamWork, "rev-parse", "HEAD");
  const alpha = await writePatch(repositories, {
    base: upstream,
    branch: "patches/alpha",
    files: { "a.txt": "A1\na2\na3\n" },
    id: "alpha",
  });
  await writePatch(repositories, {
    base: alpha,
    branch: "patches/beta",
    files: { "b.txt": "B1\nb2\nb3\n" },
    id: "beta",
  });
  const config = configure();
  const first = succeeded(
    await run(
      refresh({ config, repository: repositories.checkout, run: runId("r1") }),
    ),
  );
  assert.deepEqual(tags(first.manifest), ["alpha:Accepted", "beta:Accepted"]);
  assert.equal(first.manifest.previous, undefined);
  assert.equal(first.manifest.stack.length, 2);
  const tree = await git(
    repositories.checkout,
    "show",
    `${first.manifest.candidate}:a.txt`,
  );
  assert.equal(tree, "A1\na2\na3");

  // The same run resumes from its journal: no step, and no check, runs again.
  const checks = await fs.readFile(counter, "utf8");
  const again = succeeded(
    await run(
      refresh({ config, repository: repositories.checkout, run: runId("r1") }),
    ),
  );
  assert.deepEqual(again.manifest, first.manifest);
  assert.equal(await fs.readFile(counter, "utf8"), checks);

  const promoted = succeeded(await promoteManifest(config, first.manifest));
  assert.equal(promoted._tag, "Promoted");
  assert.equal(
    await git(repositories.fork, "rev-parse", "refs/heads/published"),
    first.manifest.candidate,
  );
  // Promoting the published stack again changes nothing.
  const repeated = succeeded(await promoteManifest(config, first.manifest));
  assert.equal(repeated._tag, "AlreadyPromoted");
});

await test("an unchanged upstream reproduces the published stack", async () => {
  const config = configure();
  const steady = succeeded(
    await run(
      refresh({ config, repository: repositories.checkout, run: runId("r1b") }),
    ),
  );
  assert.equal(
    steady.manifest.candidate,
    await git(repositories.fork, "rev-parse", "refs/heads/published"),
  );
  for (const settlement of steady.manifest.settlements)
    assert.ok(
      settlement._tag === "Accepted" && settlement.commit === settlement.source,
    );
  const promoted = succeeded(await promoteManifest(config, steady.manifest));
  assert.equal(promoted._tag, "AlreadyPromoted");
});

await test("promotion rejects another configuration or a forged stack", async () => {
  const config = configure();
  const { manifest } = succeeded(
    await run(
      refresh({ config, repository: repositories.checkout, run: runId("r1c") }),
    ),
  );
  const other = configure({ verify: [] });
  const changed = await promoteManifest(other, manifest);
  assert.ok(Exit.isFailure(changed));
  assert.match(String(changed.cause), /InvalidManifest/u);
  const [first, second] = manifest.stack;
  assert.ok(first !== undefined && second !== undefined);
  const forged = await promoteManifest(config, {
    ...manifest,
    stack: [first, { ...second, commit: first.commit }],
  });
  assert.ok(Exit.isFailure(forged));
  assert.match(String(forged.cause), /InvalidManifest/u);
});

await test("a conflicting revision holds the published one", async () => {
  // A new alpha revision touches a3; upstream rewrites a3 underneath it.
  const base = await git(repositories.upstreamWork, "rev-parse", "HEAD");
  await writePatch(repositories, {
    base,
    branch: "patches/alpha",
    files: { "a.txt": "A1\na2\nalpha\n" },
    id: "alpha",
  });
  await advanceUpstream(repositories, "upstream: a3", {
    "a.txt": "a1\na2\nupstream\n",
  });
  const config = configure();
  const held = succeeded(
    await run(
      refresh({ config, repository: repositories.checkout, run: runId("r2") }),
    ),
  );
  assert.deepEqual(tags(held.manifest), ["alpha:Held", "beta:Accepted"]);
  const [alpha] = held.manifest.settlements;
  assert.ok(alpha?._tag === "Held");
  assert.match(alpha.reason, /conflicts in a\.txt; no repair is configured/u);
  assert.equal(
    await git(
      repositories.checkout,
      "show",
      `${held.manifest.candidate}:a.txt`,
    ),
    "A1\na2\nupstream",
  );
});

await test("a model repairs a conflict in durable turns", async () => {
  const model = scripted([
    {
      calls: [
        {
          name: "write_file",
          params: { content: "A1\na2\nupstream alpha\n", path: "a.txt" },
        },
        { name: "write_file", params: { content: "x", path: "../escape.txt" } },
        { name: "run_checks", params: {} },
      ],
    },
    /* A reply without a tool call does not end the repair. */
    { text: "done, I think" },
    { calls: [{ name: "finish", params: { summary: "kept both" } }] },
  ]);
  const config = configure({ repair: { model: "anthropic/scripted" } });
  const options = {
    agent: model.agent,
    config,
    repository: repositories.checkout,
    run: runId("r3"),
  };
  const adapted = succeeded(await run(refresh(options)));
  assert.deepEqual(tags(adapted.manifest), ["alpha:Adapted", "beta:Accepted"]);
  const [alpha] = adapted.manifest.settlements;
  assert.ok(alpha?._tag === "Adapted");
  assert.equal(alpha.summary, "kept both");
  assert.equal(
    await git(repositories.checkout, "show", `${alpha.commit}:a.txt`),
    "A1\na2\nupstream alpha",
  );
  const [first] = model.prompts;
  const context = JSON.stringify(first?.content);
  assert.match(context, /upstream: a3/u);
  assert.match(context, /unavailable/u);
  await assert.rejects(fs.stat(path.join(repositories.root, "escape.txt")));
  // The text-only turn was answered with a reminder to finish.
  assert.match(
    JSON.stringify(model.prompts[2]?.content),
    /does not end the repair/u,
  );
  // Each turn sends the whole conversation, rebuilt from per-turn messages.
  assert.ok(
    (model.prompts[2]?.content.length ?? 0) >
      (model.prompts[1]?.content.length ?? 0),
  );
  // Resuming the run replays every turn from the journal.
  succeeded(await run(refresh(options)));
  assert.equal(model.prompts.length, 3);
});

await test("a declined repair holds the published revision", async () => {
  const model = scripted([
    { calls: [{ name: "decline", params: { reason: "upstream fixed it" } }] },
  ]);
  const held = succeeded(
    await run(
      refresh({
        agent: model.agent,
        config: configure({ repair: { model: "anthropic/scripted" } }),
        repository: repositories.checkout,
        run: runId("r3b"),
      }),
    ),
  );
  const [alpha] = held.manifest.settlements;
  assert.ok(alpha?._tag === "Held");
  assert.match(alpha.reason, /declined: upstream fixed it/u);
});

await test("unshippable patches are dropped or block the run", async () => {
  const config = configure({
    patches: [
      { branch: "patches/alpha", id: "alpha" },
      { branch: "patches/beta", id: "beta", requires: ["alpha"] },
      { branch: "patches/gamma", droppable: true, id: "gamma" },
      {
        branch: "patches/delta",
        droppable: true,
        id: "delta",
        requires: ["gamma"],
      },
    ],
  });
  const base = await git(repositories.upstreamWork, "rev-parse", "HEAD");
  const gamma = await writePatch(repositories, {
    base: `${base}~1`,
    branch: "patches/gamma",
    files: { "a.txt": "a1\na2\ngamma\n" },
    id: "gamma",
  });
  await writePatch(repositories, {
    base: gamma,
    branch: "patches/delta",
    files: { "c.txt": "delta\n" },
    id: "delta",
  });
  const dropped = succeeded(
    await run(
      refresh({ config, repository: repositories.checkout, run: runId("r4") }),
    ),
  );
  assert.deepEqual(tags(dropped.manifest), [
    "alpha:Held",
    "beta:Accepted",
    "gamma:Dropped",
    "delta:Dropped",
  ]);

  const blocking = configure({
    patches: [{ branch: "patches/gamma", id: "gamma" }],
  });
  const blocked = await run(
    refresh({
      config: blocking,
      repository: repositories.checkout,
      run: runId("r5"),
    }),
  );
  assert.ok(Exit.isFailure(blocked));
  assert.match(String(blocked.cause), /PatchBlocked/u);
});

await test("promotion refuses a moved published branch", async () => {
  const config = configure();
  const stale = succeeded(
    await run(
      refresh({ config, repository: repositories.checkout, run: runId("r6") }),
    ),
  );
  await git(
    repositories.checkout,
    "push",
    "--quiet",
    "--force",
    "origin",
    `${stale.manifest.upstream}:refs/heads/published`,
  );
  const refused = await promoteManifest(config, stale.manifest);
  assert.ok(Exit.isFailure(refused));
  assert.match(String(refused.cause), /ForkAdvanced/u);
});
