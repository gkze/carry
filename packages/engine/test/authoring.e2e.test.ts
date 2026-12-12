// Boundary authoring and pruning inspect real Git refs and journals.
/* Patch authoring commands and run pruning against real repositories. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import { Effect, Schema } from "effect";

import { PatchId } from "@carry/domain/identifiers";
import { checkPatches, newPatch, savePatch } from "@carry/engine/authoring";
import { anonymous } from "@carry/engine/credentials";
import { prune, refresh } from "@carry/engine/program";
import {
  commit,
  repositoryTest,
  git,
  writePatch,
} from "@carry/testing/fixture";

import { harness, runId, succeeded } from "./harness";

const patchId = Schema.decodeUnknownSync(PatchId);

await repositoryTest(
  "authoring creates, saves, and checks patch branches",
  async (repositories) => {
    const { configure, run } = harness(repositories);
    const config = configure({
      patches: [
        { branch: "patches/fresh", id: "fresh" },
        { branch: "patches/later", id: "later", requires: ["fresh"] },
      ],
    });
    const { checkout } = repositories;
    const created = succeeded(
      await run(
        newPatch({ config, id: patchId("fresh"), repository: checkout }).pipe(
          Effect.provide(anonymous),
        ),
      ),
    );
    const upstream = await git(repositories.upstreamWork, "rev-parse", "HEAD");
    assert.equal(created.base, upstream);

    /* An author's commit without a trailer is refused until it is saved. */
    await git(checkout, "checkout", "--quiet", "patches/fresh");
    await commit(checkout, "fresh: change", { "f.txt": "fresh\n" });
    const before = succeeded(
      await run(
        checkPatches({ config, repository: checkout }).pipe(
          Effect.provide(anonymous),
        ),
      ),
    );
    assert.match(before[0]?.problem ?? "", /must carry Patch-Id: fresh/u);
    const saved = succeeded(
      await run(
        savePatch({ config, id: patchId("fresh"), repository: checkout }),
      ),
    );
    assert.ok(saved.changed);
    assert.match(
      await git(checkout, "log", "-1", "--format=%B", "patches/fresh"),
      /Patch-Id: fresh/u,
    );

    /* A dependent starts on its dependency's branch. */
    const later = succeeded(
      await run(
        newPatch({ config, id: patchId("later"), repository: checkout }).pipe(
          Effect.provide(anonymous),
        ),
      ),
    );
    assert.equal(later.base, saved.commit);
    const reports = succeeded(
      await run(
        checkPatches({ config, repository: checkout }).pipe(
          Effect.provide(anonymous),
        ),
      ),
    );
    assert.deepEqual(reports[0], { patch: "fresh" });
    assert.match(reports[1]?.problem ?? "", /must carry Patch-Id: later/u);
  },
);

await repositoryTest(
  "prune keeps only the newest runs",
  async (repositories) => {
    const { configure, run } = harness(repositories);
    const { checkout } = repositories;
    const upstream = await git(repositories.upstreamWork, "rev-parse", "HEAD");
    await writePatch(repositories, {
      base: upstream,
      branch: "patches/kept",
      files: { "k.txt": "k\n" },
      id: "kept",
    });
    const single = configure({
      patches: [{ branch: "patches/kept", id: "kept" }],
    });
    for (const id of ["p1", "p2", "p3"])
      succeeded(
        await run(
          refresh({ config: single, repository: checkout, run: runId(id) }),
        ),
      );
    const removed = succeeded(
      await run(prune({ keep: 1, repository: checkout })),
    );
    assert.deepEqual(removed.toSorted(), ["p1", "p2"]);
    const runs = await fs.readdir(path.join(checkout, ".git/carry/runs"));
    assert.deepEqual(runs, ["p3"]);
    assert.equal(
      await git(checkout, "for-each-ref", "refs/carry/runs/p1/"),
      "",
    );
  },
);
