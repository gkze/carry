// Boundary repair submissions replay real snapshots and journaled checks.
import assert from "node:assert/strict";

import { Effect } from "effect";

import { refresh } from "@carry/engine/program";
import type { WorkflowVerifier } from "@carry/engine/workflows";
import { repositoryTest } from "@carry/testing/fixture";

import { harness, runId, succeeded } from "./harness";
import { scripted } from "./model";
import { conflict } from "./published";

const submit = (content: string) => ({
  calls: [
    { name: "write_file", params: { content, path: "a.txt" } },
    { name: "finish", params: { summary: "resolved conflict" } },
  ],
});

await repositoryTest(
  "an empty repair holds the viable published revision",
  async (repositories) => {
    await conflict(repositories);
    const { configure, run } = harness(repositories);
    const model = scripted([submit("a1\na2\nupstream\n")]);
    const { manifest } = succeeded(
      await run(
        refresh({
          agent: model.agent,
          config: configure({ repair: { model: "anthropic/scripted" } }),
          repository: repositories.checkout,
          run: runId("empty"),
        }),
      ),
    );
    const [alpha] = manifest.settlements;
    assert.ok(alpha?._tag === "Held");
    assert.match(alpha.reason, /no changes/u);
    assert.equal(model.prompts.length, 1);
  },
);

for (const limited of [false, true]) {
  await repositoryTest(
    limited
      ? "a failed submission cannot exceed the token budget"
      : "workflow-only repair receives the failed submission and replays",
    async (repositories) => {
      await conflict(repositories);
      const { configure, run } = harness(repositories);
      const model = scripted([
        { calls: [{ name: "run_checks", params: {} }] },
        submit("A1\na2\nfirst\n"),
        submit("A1\na2\ncorrected\n"),
      ]);
      const config = configure({
        patches: [
          {
            branch: "patches/alpha",
            id: "alpha",
            workflows: { verify: ["ci.yml"] },
          },
        ],
        repair: {
          maxTurns: 3,
          model: "anthropic/scripted",
          ...(limited ? { maxTokens: 4 } : {}),
        },
      });
      const commits: string[] = [];
      const verifier: WorkflowVerifier = ({ commit, file }) => {
        commits.push(commit);
        return Effect.succeed(
          commits.length === 1
            ? {
                _tag: "Failed",
                command: ["workflow", file],
                exitCode: 1,
                output: "missing upstream symbol",
              }
            : { _tag: "Passed" },
        );
      };
      const execute = () =>
        run(
          refresh({
            agent: model.agent,
            config,
            repository: repositories.checkout,
            run: runId("feedback"),
            verifier,
          }),
        );
      const { manifest } = succeeded(await execute());
      assert.match(JSON.stringify(model.prompts[0]?.content), /ci\.yml/u);
      assert.match(
        JSON.stringify(model.prompts[1]?.content),
        /not-configured/u,
      );
      assert.equal(manifest.settlements[0]?._tag, limited ? "Held" : "Adapted");
      if (!limited)
        assert.match(
          JSON.stringify(model.prompts[2]?.content),
          /missing upstream symbol/u,
        );
      assert.deepEqual(succeeded(await execute()).manifest, manifest);
      assert.equal(model.prompts.length, limited ? 2 : 3);
      assert.equal(commits.length, 2);
      assert.notEqual(commits[0], commits[1]);
    },
  );
}

await repositoryTest(
  "resolving a file earns a journaled follow-up turn",
  async (repositories) => {
    await conflict(repositories);
    const { configure, run } = harness(repositories);
    const model = scripted([
      {
        calls: [
          {
            name: "write_file",
            params: { content: "A1\na2\nmerged\n", path: "a.txt" },
          },
        ],
      },
      submit("A1\na2\nmerged\n"),
    ]);
    const config = configure({
      repair: { maxTurns: 1, model: "anthropic/scripted", progressTurns: 1 },
    });
    const execute = () =>
      run(
        refresh({
          agent: model.agent,
          config,
          repository: repositories.checkout,
          run: runId("progress"),
        }),
      );
    const first = succeeded(await execute());
    assert.equal(model.prompts.length, 2);
    assert.match(
      JSON.stringify(model.prompts[1]),
      /Original conflicts cleared/u,
    );
    assert.deepEqual(succeeded(await execute()).manifest, first.manifest);
    assert.equal(model.prompts.length, 2);
  },
);
