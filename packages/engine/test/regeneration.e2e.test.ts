// Boundary promotion verifies regenerated trees against Git history.
import assert from "node:assert/strict";

import { Exit, Schema } from "effect";

import type { Regeneration } from "@carry/domain/config";
import { Sha } from "@carry/domain/identifiers";
import {
  advanceUpstream,
  repositoryTest,
  git,
  writePatch,
} from "@carry/testing/fixture";
import type { Repositories } from "@carry/testing/fixture";

import { harness, succeeded } from "./harness";

const regenerate = [
  {
    command: ["sh", "-c", String.raw`cat a.txt b.txt | tr '\n' ' ' > lock.txt`],
    paths: ["lock.txt"],
  },
] satisfies readonly Regeneration[];

const regenerated = async (repositories: Repositories) => {
  const { configure, fork, refreshed, promoteManifest } = harness(repositories);
  const regenConfig = configure({
    ...fork("pub-regen"),
    patches: [{ branch: "patches/regen", id: "regen" }],
    regenerate,
  });

  const base = await advanceUpstream(repositories, "upstream: lock", {
    "lock.txt": "a1 a2 a3 b1 b2 b3 ",
  });
  await writePatch(repositories, {
    base,
    branch: "patches/regen",
    files: { "a.txt": "R1\na2\na3\n", "lock.txt": "R1 a2 a3 b1 b2 b3 " },
    id: "regen",
  });
  await advanceUpstream(repositories, "upstream: b3", {
    "b.txt": "b1\nb2\nU3\n",
    "lock.txt": "a1 a2 a3 b1 b2 U3 ",
  });

  const { manifest } = succeeded(await refreshed(regenConfig, "regen1"));
  return { manifest, promoteManifest, regenConfig };
};

await repositoryTest(
  "a conflict only in a regenerated path is regenerated and verified",
  async (repositories) => {
    const { manifest, regenConfig, promoteManifest } =
      await regenerated(repositories);
    const [regen] = manifest.settlements;
    assert.ok(regen?._tag === "Accepted", JSON.stringify(regen));
    assert.deepEqual(regen.regenerated, ["lock.txt"]);
    assert.equal(
      await git(
        repositories.checkout,
        "show",
        `${manifest.candidate}:lock.txt`,
      ),
      "R1 a2 a3 b1 b2 U3",
    );
    const promoted = succeeded(await promoteManifest(regenConfig, manifest));
    assert.equal(promoted._tag, "Promoted");
  },
);

await repositoryTest(
  "promotion rejects a forged upstream or forged content",
  async (repositories) => {
    const { manifest, regenConfig, promoteManifest } =
      await regenerated(repositories);
    succeeded(await promoteManifest(regenConfig, manifest));
    const [regen] = manifest.settlements;
    assert.ok(regen?._tag === "Accepted");
    const elsewhere = await git(
      repositories.checkout,
      "commit-tree",
      "-m",
      "not upstream",
      `${manifest.upstream}^{tree}`,
    );
    const forgedUpstream = await promoteManifest(regenConfig, {
      ...manifest,
      upstream: Schema.decodeUnknownSync(Sha)(elsewhere),
    });
    assert.ok(Exit.isFailure(forgedUpstream));
    assert.match(String(forgedUpstream.cause), /InvalidManifest/u);
    const forgedContent = await promoteManifest(regenConfig, {
      ...manifest,
      settlements: [{ ...regen, commit: manifest.upstream }],
    });
    assert.ok(Exit.isFailure(forgedContent));
    assert.match(String(forgedContent.cause), /InvalidManifest/u);
  },
);
