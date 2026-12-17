// Boundary real patch commits and the journal survive an outage.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";

import { refresh } from "@carry/engine/program";
import type { WorkflowVerifier } from "@carry/engine/workflows";
import { repositoryTest, git, writePatch } from "@carry/testing/fixture";

import { harness, runId, succeeded } from "./harness";

await repositoryTest(
  "remote checks gate patch and stack even without commands",
  async (repositories) => {
    const { configure, run } = harness(repositories);
    await writePatch(repositories, {
      base: await git(repositories.upstreamWork, "rev-parse", "HEAD"),
      branch: "patches/check",
      files: { "one.txt": "one\n" },
      id: "check",
    });
    const config = configure({
      patches: [
        {
          branch: "patches/check",
          id: "check",
          workflows: { verify: ["patch.yml"] },
        },
      ],
      verify: [],
      workflows: { verify: ["stack.yml"] },
    });
    const seen: string[] = [];
    const execute = (id: string, verifier?: WorkflowVerifier) =>
      run(
        refresh({
          config,
          repository: repositories.checkout,
          run: runId(id),
          ...(verifier === undefined ? {} : { verifier }),
        }),
      );
    const stopped = await execute("remote1");
    assert.ok(Exit.isFailure(stopped));
    assert.match(String(stopped.cause), /RunInterrupted/u);
    const { manifest } = succeeded(
      await execute("remote1", ({ file }) => {
        seen.push(file);
        return Effect.succeed({ _tag: "Passed" });
      }),
    );
    assert.deepEqual(seen, ["patch.yml", "stack.yml"]);
    assert.equal(manifest.settlements[0]?._tag, "Accepted");
    const failed = await execute("remote2", ({ file }) =>
      Effect.succeed(
        file === "patch.yml"
          ? { _tag: "Passed" }
          : {
              _tag: "Failed",
              command: ["workflow", file],
              exitCode: 1,
              output: "Rust compilation failed",
            },
      ),
    );
    assert.ok(Exit.isFailure(failed));
    assert.match(String(failed.cause), /StackRejected/u);
  },
);
