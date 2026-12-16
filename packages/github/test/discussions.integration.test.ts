// Boundary the GitHub reader decodes linked issues through a fake transport.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";

import { Discussions } from "@carry/engine/discussions";
import { githubDiscussions } from "@carry/github/discussions";

await test("read linked public discussions without sending a token", async () => {
  const urls: string[] = [];
  const adapter = githubDiscussions((url, options) => {
    urls.push(url);
    assert.equal(options.headers, undefined);
    return Promise.resolve(Response.json({ body: "context", title: "change" }));
  });
  const read = (url: string) =>
    Effect.runPromise(
      Discussions.use((reader) => reader.read(url, ["fix (#42)"])).pipe(
        Effect.provide(adapter),
      ),
    );
  assert.equal(
    (await read("https://elsewhere.test/a/b")).coverage,
    "unavailable",
  );
  assert.deepEqual(await read("https://github.com/a/b.git"), {
    coverage: "partial",
    note: "#42 change context",
  });
  assert.deepEqual(urls, ["https://api.github.com/repos/a/b/issues/42"]);
});
