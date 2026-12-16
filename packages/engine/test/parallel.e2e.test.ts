// Boundary parallel worktrees and replay preserve stack order.
import assert from "node:assert/strict";

import type { Command } from "@carry/domain/config";
import { refresh } from "@carry/engine/program";
import { repositoryTest, git, writePatch } from "@carry/testing/fixture";

import { harness, runId, succeeded, tags } from "./harness";
import { scripted } from "./model";
import { seed, conflict } from "./published";

await repositoryTest(
  "parallel siblings retain plan order through replay and promotion",
  async (repositories) => {
    await seed(repositories);
    await writePatch(repositories, {
      base: await git(repositories.upstreamWork, "rev-parse", "HEAD"),
      branch: "patches/gamma",
      files: { "g.txt": "g\n" },
      id: "gamma",
    });
    const { configure, refreshed, promoteManifest } = harness(repositories);
    /* A serial scheduler cannot pass the first check at this rendezvous. */
    const rendezvous = (own: string, other: string): readonly Command[] => [
      [
        "sh",
        "-c",
        'touch "$1" && for i in $(seq 1 100); do ' +
          'if test -e "$2"; then exit 0; fi; sleep 0.05; done; exit 1',
        "check",
        `${repositories.root}/${own}`,
        `${repositories.root}/${other}`,
      ],
    ];
    const config = configure({
      concurrency: 2,
      patches: [
        {
          branch: "patches/alpha",
          id: "alpha",
          verify: rendezvous("alpha", "gamma"),
        },
        { branch: "patches/beta", id: "beta", requires: ["alpha"] },
        {
          branch: "patches/gamma",
          id: "gamma",
          verify: rendezvous("gamma", "alpha"),
        },
      ],
    });
    const { manifest } = succeeded(await refreshed(config, "parallel"));
    assert.deepEqual(tags(manifest), [
      "alpha:Accepted",
      "beta:Accepted",
      "gamma:Accepted",
    ]);
    assert.deepEqual(
      succeeded(await refreshed(config, "parallel")).manifest,
      manifest,
    );
    assert.equal(
      succeeded(await promoteManifest(config, manifest))._tag,
      "Promoted",
    );
  },
);

await repositoryTest(
  "a compacted repair stops at its token budget and replays without a call",
  async (repositories) => {
    await conflict(repositories);
    const { configure, run } = harness(repositories);
    const model = scripted([{ text: "inspect again" }, { text: "working" }]);
    const config = configure({
      repair: {
        maxHistoryChars: 1,
        maxTokens: 4,
        model: "anthropic/scripted",
        priorRuns: true,
      },
    });
    const options = {
      agent: model.agent,
      config,
      repository: repositories.checkout,
      run: runId("budget"),
    };
    const { manifest } = succeeded(await run(refresh(options)));
    const [alpha] = manifest.settlements;
    assert.ok(alpha?._tag === "Held");
    assert.match(alpha.reason, /token budget/u);
    assert.match(JSON.stringify(model.prompts[0]), /initial: Accepted/u);
    assert.match(JSON.stringify(model.prompts[1]), /compacted/u);
    assert.deepEqual(succeeded(await run(refresh(options))).manifest, manifest);
    assert.equal(model.prompts.length, 2);
  },
);
