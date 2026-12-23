// Boundary authoring and pruning inspect real Git refs and journals.
/* Patch authoring commands and run pruning against real repositories. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import { Effect, Exit, FileSystem, Schema } from "effect";

import { PatchId } from "@carry/domain/identifiers";
import { checkPatches, newPatch, savePatch } from "@carry/engine/authoring";
import { anonymous } from "@carry/engine/credentials";
import { checkPush, commitTrailer } from "@carry/engine/hooks";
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
    assert.equal(
      succeeded(await run(commitTrailer({ config, repository: checkout }))),
      "Patch-Id: fresh",
    );
    const push = (tip: string) =>
      run(
        checkPush({
          config,
          repository: checkout,
          updates: `HEAD ${tip} refs/heads/patches/fresh ${upstream}\n`,
          upstreamRef: "refs/carry/authoring/upstream",
        }),
      );
    const unmarked = await git(checkout, "rev-parse", "HEAD");
    const saved = succeeded(
      await run(
        savePatch({ config, id: patchId("fresh"), repository: checkout }),
      ),
    );
    assert.ok(saved.changed);
    succeeded(await push(saved.commit));
    assert.ok(Exit.isFailure(await push(unmarked)));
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
  "prune refuses linked state roots before removing anything",
  async (repositories) => {
    const { run } = harness(repositories);
    const { checkout, root } = repositories;
    for (const linked of ["runs", "worktrees", "journals", "pruned"]) {
      const state = path.join(root, `state-${linked}`);
      const target = path.join(root, `other-${linked}`);
      await fs.mkdir(state);
      await fs.mkdir(target);
      await fs.symlink(target, path.join(state, linked));
      for (const id of ["first", "second"]) {
        await fs.mkdir(path.join(target, id), { recursive: true });
        await fs.mkdir(path.join(state, "runs", id), { recursive: true });
        await fs.writeFile(
          path.join(state, "runs", id, "config"),
          "a".repeat(64),
        );
        await fs.mkdir(path.join(state, "worktrees", id), { recursive: true });
      }
      const result = await run(prune({ keep: 1, repository: checkout, state }));
      assert.ok(Exit.isFailure(result));
      assert.match(String(result.cause), /StateConflict/u);
      assert.deepEqual((await fs.readdir(target)).toSorted(), [
        "first",
        "second",
      ]);
    }
  },
);

await repositoryTest(
  "prune can retry interrupted cleanup without losing the marker",
  async (repositories) => {
    const { run } = harness(repositories);
    const state = path.join(repositories.root, "state");
    const directory = path.join(state, "runs", "expired");
    await fs.mkdir(directory, { recursive: true });
    const marker = path.join(directory, "config");
    await fs.writeFile(marker, "a".repeat(64));
    const report = path.join(directory, "progress.json");
    await fs.writeFile(report, "{}");
    const cleanup = prune({
      keep: 0,
      repository: repositories.checkout,
      state,
    });
    const interrupted = await run(
      cleanup.pipe(
        Effect.updateService(FileSystem.FileSystem, (service) => ({
          ...service,
          remove: (file, options) =>
            file === report
              ? service
                  .remove(file, options)
                  .pipe(Effect.andThen(Effect.interrupt))
              : service.remove(file, options),
        })),
      ),
    );
    assert.ok(Exit.isFailure(interrupted));
    assert.deepEqual(await fs.readdir(directory), ["config"]);
    assert.deepEqual(succeeded(await run(cleanup)), ["expired"]);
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
    const directory = path.join(checkout, ".git/carry/runs");
    for (const entry of ["unclaimed", "bad marker", "invalid", "linked"])
      await fs.mkdir(path.join(directory, entry));
    const marker = path.join(directory, "p3/config");
    await fs.copyFile(marker, path.join(directory, "bad marker/config"));
    await fs.writeFile(path.join(directory, "invalid/config"), "not a digest");
    await fs.symlink(marker, path.join(directory, "linked/config"));
    await fs.symlink(path.join(directory, "p3"), path.join(directory, "alias"));
    const manifest = path.join(directory, "p3/manifest.json");
    const original = await fs.readFile(manifest, "utf8");
    for (const id of ["alias", "linked"]) {
      const result = await run(
        refresh({ config: single, repository: checkout, run: runId(id) }),
      );
      assert.ok(Exit.isFailure(result));
      assert.match(String(result.cause), /StateConflict/u);
      assert.equal(await fs.readFile(manifest, "utf8"), original);
    }
    const removed = succeeded(
      await run(prune({ keep: 1, repository: checkout })),
    );
    assert.deepEqual(removed.toSorted(), ["p1", "p2"]);
    const runs = await fs.readdir(directory);
    assert.deepEqual(runs.toSorted(), [
      "alias",
      "bad marker",
      "invalid",
      "linked",
      "p3",
      "unclaimed",
    ]);
    assert.equal(
      await git(checkout, "for-each-ref", "refs/carry/runs/p1/"),
      "",
    );
  },
);
