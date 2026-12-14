/*
 * Deterministic, scoped, bounded text search over an in-memory tree.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit } from "effect";

import { searchText } from "../src/repair/search/search";
import type {
  SearchEntry,
  SearchLimits,
  SearchTree,
} from "../src/repair/search/types";

const encoder = new TextEncoder();

interface FakeNode {
  readonly bytes?: Uint8Array;
  readonly children?: readonly string[];
  readonly kind: SearchEntry["kind"];
  readonly size?: number;
}

const textFile = (content: string, reportedSize?: number): FakeNode => {
  const bytes = encoder.encode(content);
  return { bytes, kind: "file", size: reportedSize ?? bytes.length };
};

const dirNode = (children: readonly string[]): FakeNode => ({
  children,
  kind: "directory",
});

const makeTree = (
  nodes: Readonly<Record<string, FakeNode>>,
  reads?: string[],
): SearchTree => ({
  inspect: (relativePath) => {
    const node = nodes[relativePath];
    if (node === undefined) return Effect.succeed({ kind: "missing" });
    return Effect.succeed({
      kind: node.kind,
      ...(node.size === undefined ? {} : { size: node.size }),
    });
  },
  list: (relativePath) => {
    const node = nodes[relativePath];
    return node?.children === undefined
      ? Effect.fail({ problem: `cannot list ${relativePath}` })
      : Effect.succeed(node.children);
  },
  readBytes: (relativePath, maxBytes) => {
    reads?.push(relativePath);
    const node = nodes[relativePath];
    return node?.bytes === undefined
      ? Effect.fail({ problem: `cannot read ${relativePath}` })
      : Effect.succeed(node.bytes.subarray(0, maxBytes + 1));
  },
});

const runSearch = (
  tree: SearchTree,
  options: Parameters<typeof searchText>[1],
) => Effect.runPromise(searchText(tree, options));

const runSearchExit = (
  tree: SearchTree,
  options: Parameters<typeof searchText>[1],
) => Effect.runPromiseExit(searchText(tree, options));

const smallLimits = (overrides: Partial<SearchLimits> = {}): SearchLimits => ({
  maxDepth: 16,
  maxEntries: 100,
  maxFileBytes: 1024,
  maxFiles: 100,
  maxLineLength: 80,
  maxMatches: 50,
  maxQueryLength: 100,
  maxTotalBytes: 8192,
  ...overrides,
});

await test("searches in deterministic code-unit order and skips .git", async () => {
  const tree = makeTree({
    "": dirNode(["z.ts", ".GIT", "a.ts", "dir", "B.ts", ".git"]),
    ".GIT": dirNode(["config"]),
    ".GIT/config": textFile("needle\n"),
    ".git": dirNode(["HEAD"]),
    ".git/HEAD": textFile("needle\n"),
    "B.ts": textFile("first needle here\n"),
    "a.ts": textFile("no hit\nsecond needle\n"),
    dir: dirNode(["sub.ts", ".Git"]),
    "dir/.Git": dirNode(["secret"]),
    "dir/.Git/secret": textFile("needle\n"),
    "dir/sub.ts": textFile("third needle\n"),
    "z.ts": textFile("fourth needle\n"),
  });
  const result = await runSearch(tree, { query: "needle", scope: "" });
  assert.deepEqual(result, {
    filesSearched: 4,
    matches: [
      { column: 7, line: 1, path: "B.ts", text: "first needle here" },
      { column: 8, line: 2, path: "a.ts", text: "second needle" },
      { column: 7, line: 1, path: "dir/sub.ts", text: "third needle" },
      { column: 8, line: 1, path: "z.ts", text: "fourth needle" },
    ],
    skippedBinary: 0,
    skippedLarge: 0,
    truncated: false,
  });
});

await test("scopes to a subdirectory or a single file with root-relative paths", async () => {
  const tree = makeTree({
    "": dirNode(["outside.ts", "packages"]),
    "outside.ts": textFile("target\n"),
    packages: dirNode(["alpha", "beta"]),
    "packages/alpha": dirNode(["one.ts", "two.ts"]),
    "packages/alpha/one.ts": textFile("target one\n"),
    "packages/alpha/two.ts": textFile("other\n"),
    "packages/beta": dirNode(["three.ts"]),
    "packages/beta/three.ts": textFile("target three\n"),
  });

  const sub = await runSearch(tree, {
    query: "target",
    scope: "packages/alpha",
  });
  assert.deepEqual(sub.matches, [
    { column: 1, line: 1, path: "packages/alpha/one.ts", text: "target one" },
  ]);
  assert.equal(sub.filesSearched, 2);

  const file = await runSearch(tree, {
    query: "target",
    scope: "packages/alpha/one.ts",
  });
  assert.deepEqual(file.matches, sub.matches);
  assert.equal(file.filesSearched, 1);

  const missing = await runSearchExit(tree, {
    query: "target",
    scope: "packages/missing",
  });
  assert.ok(Exit.isFailure(missing));
});

await test("matches literal metacharacters, case modes, CRLF and one match per line", async () => {
  const tree = makeTree({
    "": dirNode(["code.ts"]),
    "code.ts": textFile(
      "foo.bar(baz)[0]+*$ and foo.bar(baz)[0]+*$\r\nFOO.BAR(baz)[0]+*$\r\n",
    ),
  });
  const sensitive = await runSearch(tree, {
    caseSensitive: true,
    query: "foo.bar(baz)[0]+*$",
    scope: "",
  });
  assert.deepEqual(sensitive.matches, [
    {
      column: 1,
      line: 1,
      path: "code.ts",
      text: "foo.bar(baz)[0]+*$ and foo.bar(baz)[0]+*$",
    },
  ]);

  const insensitive = await runSearch(tree, {
    caseSensitive: false,
    query: "foo.bar(baz)[0]+*$",
    scope: "",
  });
  assert.deepEqual(insensitive.matches, [
    ...sensitive.matches,
    { column: 1, line: 2, path: "code.ts", text: "FOO.BAR(baz)[0]+*$" },
  ]);
});

await test("windows long matching lines to maxLineLength around the match", async () => {
  const tree = makeTree({
    "": dirNode(["long.ts"]),
    "long.ts": textFile(`${"a".repeat(30)}NEEDLE${"b".repeat(30)}\n`),
  });
  const result = await runSearch(tree, {
    limits: smallLimits({ maxLineLength: 16 }),
    query: "NEEDLE",
    scope: "",
  });
  const [first] = result.matches;
  assert.ok(first !== undefined);
  assert.equal(first.column, 31);
  assert.equal(first.text.length, 16);
  assert.ok(first.text.includes("NEEDLE"));
});

await test("skips binary files and oversized files without reading oversized ones", async () => {
  const reads: string[] = [];
  const tree = makeTree(
    {
      "": dirNode(["bin.dat", "grew.txt", "huge.txt", "ok.txt", "skip.link"]),
      "bin.dat": {
        bytes: new Uint8Array([0x66, 0x6f, 0x00, 0x6f]),
        kind: "file",
        size: 4,
      },
      "grew.txt": textFile("needle ".repeat(5), 5),
      "huge.txt": textFile("needle ".repeat(5), 100),
      "ok.txt": textFile("needle\n"),
      "skip.link": { kind: "skip" },
    },
    reads,
  );
  const result = await runSearch(tree, {
    limits: smallLimits({ maxFileBytes: 20 }),
    query: "needle",
    scope: "",
  });
  assert.deepEqual(result, {
    filesSearched: 1,
    matches: [{ column: 1, line: 1, path: "ok.txt", text: "needle" }],
    skippedBinary: 1,
    skippedLarge: 2,
    truncated: false,
  });
  assert.ok(!reads.includes("huge.txt"));
});

await test("rejects invalid query and maxResults inputs", async () => {
  const tree = makeTree({ "": dirNode([]) });
  const badInputs = [
    { query: "", scope: "" },
    { query: "line1\nline2", scope: "" },
    { query: "line1\rline2", scope: "" },
    { limits: smallLimits({ maxQueryLength: 3 }), query: "abcd", scope: "" },
    { maxResults: 0, query: "ab", scope: "" },
    { maxResults: -2, query: "ab", scope: "" },
    { maxResults: 1.5, query: "ab", scope: "" },
  ];
  for (const input of badInputs) {
    assert.ok(Exit.isFailure(await runSearchExit(tree, input)));
  }
});

await test("reports exact truncation reasons for every configured limit", async () => {
  const matchTree = makeTree({
    "": dirNode(["a.ts", "b.ts"]),
    "a.ts": textFile("hit 1\nhit 2\n"),
    "b.ts": textFile("hit 3\n"),
  });
  const hit = (overrides: Partial<Parameters<typeof searchText>[1]>) =>
    runSearch(matchTree, { query: "hit", scope: "", ...overrides });

  const exact = await hit({ maxResults: 3 });
  assert.equal(exact.matches.length, 3);
  assert.equal(exact.truncated, false);
  assert.equal(exact.truncatedReason, undefined);

  const capped = await hit({ maxResults: 2 });
  assert.equal(capped.matches.length, 2);
  assert.equal(capped.truncatedReason, "max_results");

  const clamped = await hit({
    limits: smallLimits({ maxMatches: 1 }),
    maxResults: 50,
  });
  assert.equal(clamped.matches.length, 1);
  assert.equal(clamped.truncatedReason, "max_results");

  assert.equal(
    (await hit({ limits: smallLimits({ maxFiles: 1 }) })).truncatedReason,
    "max_files",
  );
  assert.equal(
    (await hit({ limits: smallLimits({ maxTotalBytes: 12 }) })).truncatedReason,
    "max_bytes",
  );
  assert.equal(
    (await hit({ limits: smallLimits({ maxEntries: 1 }) })).truncatedReason,
    "max_entries",
  );

  const deepTree = makeTree({
    "": dirNode(["dir", "z.ts"]),
    dir: dirNode(["sub"]),
    "dir/sub": dirNode(["deep.ts"]),
    "dir/sub/deep.ts": textFile("hit deep\n"),
    "z.ts": textFile("hit shallow\n"),
  });
  const depthCapped = await runSearch(deepTree, {
    limits: smallLimits({ maxDepth: 1 }),
    query: "hit",
    scope: "",
  });
  assert.deepEqual(depthCapped.matches, [
    { column: 1, line: 1, path: "z.ts", text: "hit shallow" },
  ]);
  assert.equal(depthCapped.truncatedReason, "max_depth");
});
