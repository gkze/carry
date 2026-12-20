// Boundary real commits, repair snapshots, promotion and durable recovery.
import assert from "node:assert/strict";

import { Exit } from "effect";

import { refresh } from "@carry/engine/program";
import { repositoryTest, git, writePatch } from "@carry/testing/fixture";

import { harness, runId, succeeded, tags } from "./harness";
import { scripted } from "./model";

for (const downstream of [false, true]) {
  await repositoryTest(
    downstream
      ? "recover a failed promotion only once"
      : "repair the unique stack regression and rebuild dependents",
    async (repositories) => {
      const { configure, run, refreshed, promoteManifest } =
        harness(repositories);
      const base = await git(repositories.upstreamWork, "rev-parse", "HEAD");
      await writePatch(repositories, {
        base,
        branch: "patches/alpha",
        files: { "slot.rs": "readability: u16\n" },
        id: "alpha",
      });
      await writePatch(repositories, {
        base,
        branch: "patches/beta",
        files: { "extra.txt": "extra\n" },
        id: "beta",
      });
      const check = [
        "sh",
        "-c",
        "! test -e slot.rs || grep -q u32 slot.rs",
      ] as const;
      const config = configure({
        repair: {
          downstream: [check],
          model: "anthropic/scripted",
          stack: true,
        },
        verify: downstream ? [] : [check],
      });
      const model = scripted([
        {
          calls: [
            {
              name: "write_file",
              params: { content: "readability: u32\n", path: "slot.rs" },
            },
            { name: "finish", params: { summary: "widen cache field" } },
          ],
        },
      ]);
      const failed = downstream
        ? succeeded(await refreshed(config, "original")).manifest
        : undefined;
      if (failed !== undefined)
        succeeded(await promoteManifest(config, failed));
      const options = {
        agent: model.agent,
        config,
        repository: repositories.checkout,
        run: runId("repair"),
        ...(failed === undefined ? {} : { failed }),
      };
      const { manifest } = succeeded(await run(refresh(options)));
      assert.deepEqual(tags(manifest), ["alpha:Adapted", "beta:Accepted"]);
      assert.deepEqual(
        succeeded(await run(refresh(options))).manifest,
        manifest,
      );
      assert.equal(model.prompts.length, 1);
      succeeded(await promoteManifest(config, manifest));
      if (failed !== undefined) {
        assert.equal(manifest.recoveredFrom, failed.candidate);
        for (const prior of [failed, manifest]) {
          const stopped: Exit.Exit<unknown, unknown> = await run(
            refresh({
              ...options,
              failed: prior,
              run: runId(prior === failed ? "stale" : "recursive"),
            }),
          );
          assert.ok(Exit.isFailure(stopped));
          assert.match(String(stopped.cause), /StackRejected/u);
        }
      }
    },
  );
}
