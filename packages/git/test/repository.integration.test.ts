// Boundary exercise the native binding against real Git objects and remotes.
import assert from "node:assert/strict";
import path from "node:path";

import { Effect, Schema } from "effect";

import { hasCommit, isAncestor, singleParent } from "#src/history";
import { open, withRemote } from "#src/repository";
import { Sha } from "@carry/domain/identifiers";
import { commit, git, repositoryTest } from "@carry/testing/fixture";

const decode = Schema.decodeUnknownSync(Sha);
const missing = decode("f".repeat(40));

await repositoryTest(
  "native errors retain their class and code across throws and rejections",
  async ({ checkout, root }) => {
    const repository = await Effect.runPromise(open(checkout));
    const sync = Effect.runSync(Effect.flip(singleParent(repository, missing)));
    assert.equal(sync.gitCode, "NotFound");
    assert.equal(sync.rawCode, -3);
    assert.equal(sync.gitClass, "Odb");
    assert.equal(sync.rawClass, 9);
    const rejected = await Effect.runPromise(
      Effect.flip(open(path.join(root, "missing"))),
    );
    assert.equal(rejected.gitCode, "NotFound");
    assert.equal(rejected.rawCode, -3);
    assert.equal(rejected.gitClass, "Os");
    assert.equal(rejected.rawClass, 2);
  },
);

await repositoryTest(
  "history distinguishes unrelated roots, missing objects and non-commits",
  async ({ upstreamWork }) => {
    const rev = async (spec: string) =>
      decode(await git(upstreamWork, "rev-parse", spec));
    const root = await rev("HEAD");
    const tree = await rev("HEAD^{tree}");
    const child = decode(await commit(upstreamWork, "child", { child: "new" }));
    const build = async (...parents: string[]) =>
      decode(
        await git(upstreamWork, "commit-tree", tree, "-m", "test", ...parents),
      );
    const unrelated = await build();
    const merge = await build("-p", child, "-p", unrelated);
    const repository = await Effect.runPromise(open(upstreamWork));
    const parent = (id: Sha) => Effect.runSync(singleParent(repository, id));
    assert.deepEqual(parent(root), { _tag: "Root" });
    assert.deepEqual(parent(child), { _tag: "Parent", sha: root });
    assert.deepEqual(parent(merge), { _tag: "Merge" });

    const ancestor = (base: Sha, tip: Sha) =>
      Effect.runSync(isAncestor(repository, base, tip));
    assert.equal(ancestor(root, root), true);
    assert.equal(ancestor(root, child), true);
    assert.equal(ancestor(child, root), false);
    assert.equal(ancestor(root, unrelated), false);
    assert.equal(ancestor(unrelated, merge), true);
    for (const [base, tip] of [
      [root, missing],
      [missing, root],
      [missing, missing],
    ] as const) {
      const failure = Effect.runSync(
        Effect.flip(isAncestor(repository, base, tip)),
      );
      assert.equal(failure.gitCode, "NotFound");
    }
    assert.equal(Effect.runSync(hasCommit(repository, child)), true);
    assert.equal(Effect.runSync(hasCommit(repository, missing)), false);
    assert.equal(
      Effect.runSync(Effect.flip(hasCommit(repository, tree)))._tag,
      "GitError",
    );
  },
);

await repositoryTest(
  "URL and path remotes never mutate repository configuration",
  async ({ checkout, fork, upstream }) => {
    const repository = await Effect.runPromise(open(checkout));
    const inspect = (location: string) =>
      Effect.runSync(
        withRemote(repository, location, (remote) =>
          Effect.sync(() => ({
            names: repository.remoteNames(),
            url: remote.url(),
          })),
        ),
      );
    assert.deepEqual(inspect("origin"), { names: ["origin"], url: fork });
    assert.deepEqual(inspect(upstream), { names: ["origin"], url: upstream });
    const url = "https://example.invalid/repo.git";
    assert.deepEqual(inspect(url), { names: ["origin"], url });
  },
);

await repositoryTest(
  "native commit queries reject abbreviated object IDs",
  async ({ upstreamWork }) => {
    const repository = await Effect.runPromise(open(upstreamWork));
    const head = await git(upstreamWork, "rev-parse", "HEAD");
    const short = head.slice(0, 7);
    const invalid = { gitCode: "InvalidSpec" };
    assert.throws(() => repository.hasCommit(short), invalid);
    assert.throws(() => repository.graphDescendantOf(short, head), invalid);
    assert.throws(() => repository.graphDescendantOf(head, short), invalid);
  },
);

await repositoryTest(
  "tree lookup distinguishes invalid paths from absence",
  async ({ upstreamWork }) => {
    const repository = await Effect.runPromise(open(upstreamWork));
    const tree = repository
      .getCommit(await git(upstreamWork, "rev-parse", "HEAD"))
      .tree();
    assert.equal(tree.getPath("no-such-file"), null);
    assert.throws(() => tree.getPath("invalid\0path"));
  },
);
