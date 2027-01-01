// Boundary replay and promotion must agree on actual Git trees.

import assert from "node:assert/strict";

import { Exit } from "effect";

import { configDigest } from "@carry/domain/config";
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
  "refresh and promotion independently constrain JSON repairs",
  async (repositories) => {
    const { configure, run, promoteManifest } = harness(repositories);
    const base = await git(repositories.upstreamWork, "rev-parse", "HEAD");
    await writePatch(repositories, {
      base,
      branch: "patches/json",
      files: { "a.txt": "a1\na2\nlocal\n" },
      id: "json",
    });
    await advanceUpstream(repositories, "move records", {
      "a.txt": "a1\na2\nremote\n",
      "docs.json": '[{"id":"old"}]',
      "hash.json": '{"first":"aaaa","second":"1111"}',
    });
    const config = configure({
      patches: [
        {
          branch: "patches/json",
          id: "json",
          jsonRepairs: [
            { keys: ["first"], kind: "hex", path: "hash.json" },
            { keys: ["second"], kind: "hex", path: "hash.json" },
            {
              entry: { id: "new" },
              key: "id",
              kind: "insert",
              path: "docs.json",
            },
          ],
          verify: [["true"]],
        },
      ],
      repair: { model: "anthropic/scripted" },
    });
    const model = scripted([
      {
        calls: [
          {
            name: "write_file",
            params: { content: "a1\na2\ncombined\n", path: "a.txt" },
          },
          {
            name: "write_file",
            params: {
              content: '{"first":"bbbb","second":"2222"}',
              path: "hash.json",
            },
          },
          {
            name: "write_file",
            params: {
              content: '[{"id":"old"},{"id":"new"}]',
              path: "docs.json",
            },
          },
          { name: "finish", params: { summary: "updated records" } },
        ],
      },
    ]);
    const { manifest } = succeeded(
      await run(
        refresh({
          agent: model.agent,
          config,
          repository: repositories.checkout,
          run: runId("json1"),
        }),
      ),
    );
    assert.deepEqual(tags(manifest), ["json:Adapted"]);
    /*
     * A compromised refresh can copy the trusted digest into its manifest.
     * Promotion must also check the actual record against the policy.
     */
    const stricter = configure({
      patches: [
        {
          branch: "patches/json",
          id: "json",
          jsonRepairs: [
            { keys: ["first"], kind: "hex", path: "hash.json" },
            { keys: ["second"], kind: "hex", path: "hash.json" },
            {
              entry: { id: "different" },
              key: "id",
              kind: "insert",
              path: "docs.json",
            },
          ],
          verify: [["true"]],
        },
      ],
      repair: { model: "anthropic/scripted" },
    });
    assert.notEqual(configDigest(stricter), manifest.config);
    const forged = await promoteManifest(stricter, {
      ...manifest,
      config: configDigest(stricter),
    });
    assert.ok(Exit.isFailure(forged));
    assert.match(String(forged.cause), /cannot ship adapted.*docs\.json/u);
    assert.match(JSON.stringify(model.prompts), /jsonRepairs/u);
    assert.equal(
      succeeded(await promoteManifest(config, manifest))._tag,
      "Promoted",
    );
  },
);
