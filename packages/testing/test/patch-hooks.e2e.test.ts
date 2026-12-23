// Boundary Git runs the installed-style pre-push hook and the real Carry CLI.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { commit, git, repositoryTest } from "@carry/testing/fixture";

await repositoryTest(
  "the offline hook checks the pushed tip before Git updates the fork",
  async ({ checkout, root, fork, upstream }) => {
    const config = path.join(root, "control.json");
    const hooks = path.join(checkout, ".git", "hooks");
    await fs.mkdir(hooks, { recursive: true });
    await fs.writeFile(
      config,
      JSON.stringify({
        fork: { branch: "published", remote: fork },
        patches: [{ branch: "topic", id: "example" }],
        upstream: { branch: "main", url: upstream },
        version: 1,
      }),
    );
    const cli = path.resolve("apps/cli/src/main.ts");
    const command = `"${process.execPath}" --no-install --no-env-file "${cli}"`;
    const executable = 0o755;
    await fs.writeFile(
      path.join(root, "carry"),
      `#!/bin/sh
exec ${command} "$@"
`,
      { mode: executable },
    );
    const example = await fs.readFile("examples/git/pre-push", "utf8");
    await fs.writeFile(
      path.join(hooks, "pre-push"),
      `#!/bin/sh
export PATH="${root}:$PATH"
export CARRY_PATCH_CONFIG="${config}"
${example}
`,
      { mode: executable },
    );
    await git(checkout, "checkout", "-b", "topic", "FETCH_HEAD");
    await git(checkout, "update-ref", "refs/carry/authoring/upstream", "HEAD");
    const push = () => git(checkout, "push", "origin", "HEAD:refs/heads/topic");
    await commit(checkout, "without trailer", { "topic.txt": "feature\n" });
    await assert.rejects(push(), /carry patch save example/u);
    await git(checkout, "commit", "--amend", "-m", "wrong\n\nPatch-Id: other");
    await assert.rejects(push(), /Patch-Id: example/u);
    await git(
      checkout,
      "commit",
      "--amend",
      "-m",
      "duplicate\n\nPatch-Id: example\nPatch-Id: example",
    );
    await assert.rejects(push(), /Patch-Id: example/u);
    await git(
      checkout,
      "config",
      "alias.patch-commit",
      `!f() { t=$(${command} patch trailer -c "${config}") && ` +
        'git commit --trailer "$t" "$@"; }; f',
    );
    await git(checkout, "patch-commit", "--amend", "-m", "fixed");
    await push();
    assert.equal(
      await git(fork, "rev-parse", "topic"),
      await git(checkout, "rev-parse", "HEAD"),
    );
  },
);
