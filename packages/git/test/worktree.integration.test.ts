// Boundary real linked files, packed refs and worktree registrations.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import { Effect, Schema } from "effect";

import { openWorktree, removeWorktree } from "#src/linked";
import { deleteRef, listRefs, setRef, target } from "#src/refs";
import { open } from "#src/repository";
import { conflictMarkers, removePaths, restorePaths } from "#src/worktree";
import { Sha } from "@carry/domain/identifiers";
import { git, repositoryTest } from "@carry/testing/fixture";

await repositoryTest(
  "strip, restore and marker reads reject linked parents",
  async ({ root, upstreamWork }) => {
    const repository = await Effect.runPromise(open(upstreamWork));
    const worktree = { directory: upstreamWork, repository };
    const at = Schema.decodeUnknownSync(Sha)(
      await git(upstreamWork, "rev-parse", "HEAD"),
    );
    const outside = path.join(root, "outside");
    await fs.mkdir(outside);
    const sentinel = path.join(outside, "child");
    await fs.writeFile(sentinel, "keep");
    await fs.symlink(outside, path.join(upstreamWork, "linked"));
    const paths = ["linked/child"];
    for (const operation of [
      removePaths(worktree, paths),
      restorePaths(worktree, at, paths),
      Effect.asVoid(conflictMarkers(worktree, at, paths)),
    ]) {
      assert.equal(
        (await Effect.runPromise(Effect.flip(operation)))._tag,
        "GitError",
      );
      assert.equal(await fs.readFile(sentinel, "utf8"), "keep");
    }
    await Effect.runPromise(removePaths(worktree, ["linked"]));
    assert.equal(await fs.readFile(sentinel, "utf8"), "keep");
  },
);
await repositoryTest(
  "missing, invalid and packed refs remain distinct",
  async ({ upstreamWork, root }) => {
    const repository = await Effect.runPromise(open(upstreamWork));
    const at = Schema.decodeUnknownSync(Sha)(
      await git(upstreamWork, "rev-parse", "HEAD"),
    );
    const name = "refs/carry/test/entry";
    assert.equal(Effect.runSync(target(repository, name)), undefined);
    assert.equal(
      Effect.runSync(Effect.flip(target(repository, "refs/heads/not..valid")))
        .gitCode,
      "InvalidSpec",
    );
    assert.equal(Effect.runSync(target(repository, "HEAD")), at);
    await Effect.runPromise(setRef(repository, name, at));
    await git(upstreamWork, "pack-refs", "--all");
    const linked = path.join(root, "linked");
    await git(upstreamWork, "worktree", "add", "--detach", linked);
    const work = await Effect.runPromise(open(linked));
    assert.deepEqual(
      await Effect.runPromise(listRefs(work, "refs/carry/test/")),
      new Map([[name, at]]),
    );
    await Effect.runPromise(deleteRef(work, name));
    assert.equal(Effect.runSync(target(repository, name)), undefined);
  },
);
await repositoryTest(
  "a name collision never grants ownership of another checkout",
  async ({ upstreamWork, root }) => {
    const repository = await Effect.runPromise(open(upstreamWork));
    const at = Schema.decodeUnknownSync(Sha)(
      await git(upstreamWork, "rev-parse", "HEAD"),
    );
    const name = "unrelated";
    const directory = path.join(root, "requested");
    await git(upstreamWork, "branch", name);
    await Effect.runPromise(
      Effect.flip(openWorktree(repository, { at, directory, name })),
    );
    assert.equal(await git(upstreamWork, "rev-parse", name), at);
    const other = path.join(root, name);
    await git(upstreamWork, "worktree", "add", other, name);
    await Effect.runPromise(
      Effect.flip(openWorktree(repository, { at, directory, name })),
    );
    await Effect.runPromise(
      Effect.flip(removeWorktree(repository, name, directory)),
    );
    assert.equal(await git(other, "branch", "--show-current"), name);
  },
);

await repositoryTest(
  "registered worktrees cannot be created under linked parents",
  async ({ root, upstreamWork }) => {
    const repository = await Effect.runPromise(open(upstreamWork));
    const at = Schema.decodeUnknownSync(Sha)(
      await git(upstreamWork, "rev-parse", "HEAD"),
    );
    const outside = path.join(root, "other");
    await fs.mkdir(outside);
    const parent = path.join(root, "alias");
    await fs.symlink(outside, parent);
    const directory = path.join(parent, "work");
    await Effect.runPromise(
      Effect.flip(
        openWorktree(repository, { at, directory, name: "new-worktree" }),
      ),
    );
    assert.deepEqual(await fs.readdir(outside), []);
  },
);
