// Boundary resolve real libgit2 fetch and push URLs before any remote mutation.
import assert from "node:assert/strict";

import { Effect, Redacted, Schema } from "effect";

import { sandbox } from "#src/workflow-stage";
import { Sha } from "@carry/domain/identifiers";
import { git, repositoryTest } from "@carry/testing/fixture";

await repositoryTest(
  "check the Actions viewer and both Git destinations before staging",
  async ({ checkout }) => {
    const repo = "owner/sandbox";
    const forkRemote = "publication";
    await git(
      checkout,
      "remote",
      "add",
      forkRemote,
      "https://github.com/owner/published.git",
    );
    const input = {
      commit: Schema.decodeSync(Sha)("a".repeat(40)),
      file: "ci.yml",
      forkRemote,
      journal: checkout,
      repository: checkout,
      timeoutMinutes: 1,
      upstreamUrl: "https://github.com/base/app",
    };
    const authorize = (login: string) =>
      Effect.runPromise(
        sandbox(input, repo, {
          send: (_url, { body }) => {
            assert.match(body, /VerificationIdentity/u);
            return Promise.resolve({
              json: () =>
                Promise.resolve({
                  data: {
                    repository: {
                      isFork: false,
                      isPrivate: true,
                      nameWithOwner: repo,
                    },
                    viewer: { login },
                  },
                }),
              ok: true,
              status: 200,
            });
          },
          token: Redacted.make("fixture"),
        }),
      );
    await assert.rejects(authorize("publisher"), /built-in Actions token/u);
    const bot = "github-actions[bot]";
    assert.equal(typeof (await authorize(bot)), "function");
    await git(
      checkout,
      "remote",
      "set-url",
      "--push",
      forkRemote,
      "git@github.com:owner/sandbox.git",
    );
    await assert.rejects(authorize(bot), /built-in Actions token/u);
  },
);
