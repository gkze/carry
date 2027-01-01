// Boundary blocked refresh review handoff and review-only promotion on Git.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";

import { PatchId, Sha } from "@carry/domain/identifiers";
import { acceptProposal } from "@carry/engine/authoring";
import { anonymous } from "@carry/engine/credentials";
import {
  loadReviewManifest,
  reviewsPath,
  runTransferPath,
  stateDirectory,
} from "@carry/engine/files";
import { refresh } from "@carry/engine/program";
import {
  advanceUpstream,
  git,
  repositoryTest,
  writePatch,
} from "@carry/testing/fixture";

import { harness, runId, succeeded } from "./harness";
import { scripted } from "./model";

await repositoryTest(
  "blocked adaptation writes reviews.json and promotes review refs only",
  async (repositories) => {
    const { configure, fork, run, promoteManifest } = harness(repositories);
    const before = await git(repositories.upstreamWork, "rev-parse", "HEAD");
    await writePatch(repositories, {
      base: before,
      branch: "patches/blocked-scope",
      files: { "a.txt": "a1\na2\nscope\n" },
      id: "blocked-scope",
    });
    const upstreamTip = await advanceUpstream(repositories, "upstream: a3", {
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
      ...fork("pub-blocked-review"),
      patches: [
        {
          branch: "patches/blocked-scope",
          droppable: false,
          id: "blocked-scope",
        },
      ],
      repair: { model: "anthropic/scripted" },
    });
    const id = runId("blocked-review");
    const failed = await run(
      refresh({
        agent: model.agent,
        config,
        repository: repositories.checkout,
        run: id,
      }),
    );
    assert.ok(Exit.isFailure(failed));
    assert.match(String(failed.cause), /PatchBlocked/u);

    const state = succeeded(await run(stateDirectory(repositories.checkout)));
    const reviews = succeeded(
      await run(loadReviewManifest(reviewsPath(state, id))),
    );
    assert.equal(reviews.proposals.length, 1);
    const [proposed] = reviews.proposals;
    assert.equal(proposed.patch, "blocked-scope");
    assert.equal(proposed.base, upstreamTip);

    const forged = await promoteManifest(
      config,
      { ...reviews, previous: Sha.make(before) },
      runTransferPath(state, reviews.run),
    );
    assert.ok(Exit.isFailure(forged));
    assert.match(String(forged.cause), /ForkAdvanced/u);

    const promoted = succeeded(
      await promoteManifest(
        config,
        reviews,
        runTransferPath(state, reviews.run),
      ),
    );
    assert.equal(promoted._tag, "Promoted");
    assert.equal(promoted.candidate, undefined);
    assert.equal(
      await git(
        repositories.fork,
        "rev-parse",
        "refs/heads/carry/review/blocked-scope",
      ),
      proposed.proposal,
    );
    assert.equal(
      await git(
        repositories.fork,
        "rev-parse",
        "refs/heads/carry/review-base/blocked-scope",
      ),
      upstreamTip,
    );
    await assert.rejects(
      git(repositories.fork, "rev-parse", "refs/heads/pub-blocked-review"),
    );

    const accepted = succeeded(
      await run(
        acceptProposal({
          config,
          id: PatchId.make("blocked-scope"),
          manifest: reviews,
          repository: repositories.checkout,
        }).pipe(Effect.provide(anonymous)),
      ),
    );
    assert.equal(accepted.commit, proposed.proposal);
  },
);
