// Boundary real filesystem traversal, symlinks and toolkit schemas.
/*
 * Integration tests for confined, deterministic text search through
 * `RepairToolkit` and `searchWorktree` against a real temporary worktree.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import * as BunServices from "@effect/platform-bun/BunServices";
import { Effect, Option, Stream } from "effect";
import type { Schema } from "effect";
import { Tool } from "effect/ai";

import { searchWorktree } from "../src/repair/search/fs";
import { searchFileByteLimit } from "../src/repair/search/types";
import { RepairToolkit, repairHandlers } from "../src/repair/tools";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "carry search "));
after(() => fs.rm(root, { force: true, recursive: true }));

const policy = { environment: [], timeoutMinutes: 1 };

const run = <A, E>(effect: Effect.Effect<A, E, BunServices.BunServices>) =>
  Effect.runPromise(effect.pipe(Effect.provide(BunServices.layer)));

const callSearch = (directory: string, params: Schema.Json) =>
  run(
    Effect.gen(function* () {
      const toolkit = yield* RepairToolkit.pipe(
        Effect.provide(repairHandlers({ checks: [], directory, policy })),
      );
      const stream = yield* toolkit.handle("search_text", params, "call");
      const last = yield* Stream.runLast(stream);
      const result = Option.getOrUndefined(last);
      assert.ok(result !== undefined);
      return { isFailure: result.isFailure, value: result.encodedResult };
    }),
  );

await test("search_text stays inside the worktree and out of .git and symlinks", async () => {
  const worktree = path.join(root, "confined");
  const outside = path.join(root, "outside");
  await fs.mkdir(path.join(worktree, "src"), { recursive: true });
  await fs.mkdir(path.join(worktree, "sub", ".git"), { recursive: true });
  await fs.mkdir(path.join(worktree, ".git"), { recursive: true });
  await fs.mkdir(outside, { recursive: true });

  await fs.writeFile(path.join(outside, "secret.txt"), "needle outside\n");
  await fs.writeFile(path.join(worktree, ".git", "config"), "needle git\n");
  await fs.writeFile(
    path.join(worktree, "sub", ".git", "config"),
    "needle subgit\n",
  );
  await fs.writeFile(
    path.join(worktree, "src", "alpha.ts"),
    "const marker = 'needle alpha';\n",
  );
  await fs.writeFile(
    path.join(worktree, "src", "beta.ts"),
    "const other = 'NEEDLE BETA';\n",
  );
  await fs.symlink(outside, path.join(worktree, "escape-dir"));
  await fs.symlink(
    path.join(outside, "secret.txt"),
    path.join(worktree, "escape-file.txt"),
  );
  await fs.symlink(
    path.join(worktree, ".git", "config"),
    path.join(worktree, "git-file-link"),
  );
  await fs.symlink(path.join(worktree, ".git"), path.join(worktree, "git-dir"));
  await fs.symlink(
    path.join(worktree, "does-not-exist"),
    path.join(worktree, "dangling"),
  );
  await fs.symlink(worktree, path.join(worktree, "loop"));
  await fs.symlink(
    path.join(worktree, "src"),
    path.join(worktree, "src-alias"),
  );
  await fs.symlink(
    path.join(worktree, "src", "alpha.ts"),
    path.join(worktree, "alpha-alias.ts"),
  );

  const refused = [
    { path: "../outside", query: "needle" },
    { path: "/tmp", query: "needle" },
    { path: ".git", query: "needle" },
    { path: ".GIT/config", query: "needle" },
    { path: "sub/.git", query: "needle" },
    { path: "escape-dir", query: "needle" },
    { path: "escape-dir/secret.txt", query: "needle" },
    { path: "escape-file.txt", query: "needle" },
    { path: "git-file-link", query: "needle" },
    { path: "git-dir", query: "needle" },
    { path: "dangling", query: "needle" },
    { path: "missing-path", query: "needle" },
    { query: "" },
    { query: "a\nb" },
    { maxResults: 0, query: "needle" },
  ] as const;

  for (const params of refused) {
    const response = await callSearch(worktree, params);
    assert.equal(
      response.isFailure,
      true,
      `expected failure for ${JSON.stringify(params)}`,
    );
  }

  /*
   * Full-worktree search skips escaping, dangling, cyclic, `.git`, and
   * directory symlinks, while following in-worktree file symlinks.
   */
  const full = await callSearch(worktree, { query: "needle" });
  assert.equal(full.isFailure, false);
  assert.deepEqual(full.value, {
    filesSearched: 3,
    matches: [
      {
        column: 17,
        line: 1,
        path: "alpha-alias.ts",
        text: "const marker = 'needle alpha';",
      },
      {
        column: 17,
        line: 1,
        path: "src/alpha.ts",
        text: "const marker = 'needle alpha';",
      },
    ],
    skippedBinary: 0,
    skippedLarge: 0,
    truncated: false,
  });

  /* Explicit directory or file symlink inside the worktree works as scope. */
  const viaAliasDir = await callSearch(worktree, {
    caseSensitive: false,
    path: "src-alias",
    query: "needle",
  });
  assert.equal(viaAliasDir.isFailure, false);
  assert.deepEqual(viaAliasDir.value, {
    filesSearched: 2,
    matches: [
      {
        column: 17,
        line: 1,
        path: "src-alias/alpha.ts",
        text: "const marker = 'needle alpha';",
      },
      {
        column: 16,
        line: 1,
        path: "src-alias/beta.ts",
        text: "const other = 'NEEDLE BETA';",
      },
    ],
    skippedBinary: 0,
    skippedLarge: 0,
    truncated: false,
  });

  /* Single-file scope reports the root-relative path. */
  const singleFile = await callSearch(worktree, {
    path: "src/alpha.ts",
    query: "needle",
  });
  assert.equal(singleFile.isFailure, false);
  assert.deepEqual(singleFile.value, {
    filesSearched: 1,
    matches: [
      {
        column: 17,
        line: 1,
        path: "src/alpha.ts",
        text: "const marker = 'needle alpha';",
      },
    ],
    skippedBinary: 0,
    skippedLarge: 0,
    truncated: false,
  });
});

await test("search_text skips real binary and oversized files and respects maxResults", async () => {
  const worktree = path.join(root, "bounds");
  await fs.mkdir(path.join(worktree, "nested"), { recursive: true });
  await fs.writeFile(
    path.join(worktree, "binary.bin"),
    Buffer.from([0x6e, 0x65, 0x65, 0x00, 0x64, 0x6c, 0x65]),
  );
  await fs.writeFile(
    path.join(worktree, "large.txt"),
    `${"x".repeat(searchFileByteLimit)}needle\n`,
  );
  await fs.writeFile(
    path.join(worktree, "nested", "one.txt"),
    "needle one\nneedle two\n",
  );
  await fs.writeFile(
    path.join(worktree, "nested", "two.txt"),
    "needle three\n",
  );
  await fs.writeFile(path.join(worktree, "zeta.txt"), "needle four\n");

  const bounded = await callSearch(worktree, {
    maxResults: 2,
    query: "needle",
  });
  assert.equal(bounded.isFailure, false);
  assert.deepEqual(bounded.value, {
    filesSearched: 2,
    matches: [
      { column: 1, line: 1, path: "nested/one.txt", text: "needle one" },
      { column: 1, line: 2, path: "nested/one.txt", text: "needle two" },
    ],
    skippedBinary: 1,
    skippedLarge: 1,
    truncated: true,
    truncatedReason: "max_results",
  });

  /* Verify JSON Schema generation for Pi and Effect AI runtimes. */
  const schema = Tool.getJsonSchema(RepairToolkit.tools.search_text);
  assert.equal(schema["type"], "object");

  /* Direct searchWorktree respects custom limits cleanly. */
  const direct = await Effect.runPromise(
    searchWorktree(worktree, { path: "nested", query: "needle" }),
  );
  assert.equal(direct.matches.length, 3);
  assert.equal(direct.truncated, false);
});
