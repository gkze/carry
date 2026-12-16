import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";

import {
  GitHubEndpoint,
  GitHubServer,
  parseRemote,
} from "@carry/github/remote";

await test("only Git transport accepts local file URLs", () => {
  for (const schema of [GitHubServer, GitHubEndpoint]) {
    const decode = Schema.decodeUnknownSync(schema);
    assert.equal(
      decode("https://github.example/api").hostname,
      "github.example",
    );
    assert.equal(decode("http://localhost:8080").port, "8080");
    assert.throws(() => decode("/not-a-url"));
    assert.throws(() => decode("mailto:owner@example.com"));
    assert.throws(() => decode("https://user:private@github.example"));
  }
  assert.equal(
    Schema.decodeUnknownSync(GitHubServer)("file:///tmp/server").protocol,
    "file:",
  );
  assert.throws(() =>
    Schema.decodeUnknownSync(GitHubEndpoint)("file:///tmp/server"),
  );
});

await test("server URLs must allow appending the repository path", () => {
  const decode = Schema.decodeUnknownSync(GitHubServer);
  assert.equal(decode("https://example.org/git/").pathname, "/git/");
  for (const suffix of ["?query", "#fragment", "?", "#"])
    assert.throws(() => decode(`https://example.org/git${suffix}`));
});

const github = new URL("https://github.com");

await test("parses GitHub remotes on the configured host only", () => {
  for (const url of [
    "https://github.com/gkze/carry.git",
    "git@github.com:gkze/carry.git",
    "git@GitHub.com:gkze/carry.git",
    "ssh://git@github.com/gkze/carry.git",
  ])
    assert.deepEqual(parseRemote(url, github), {
      name: "carry",
      owner: "gkze",
    });
  assert.equal(
    parseRemote("https://example.com/gkze/carry", github),
    undefined,
  );
  assert.equal(parseRemote("/tmp/fork.git", github), undefined);
});

await test("remote routing preserves the configured server boundary", () => {
  for (const url of [
    "https://github.com:8443/gkze/carry.git",
    "file://github.com/gkze/carry.git",
    "ftp://github.com/gkze/carry.git",
    "git@github.com:gkze/..",
    "https://github.com/gkze/carry.git?other=1",
  ])
    assert.equal(parseRemote(url, github), undefined);
  const enterprise = new URL("https://example.org:8443/git/");
  assert.deepEqual(
    parseRemote("https://example.org:8443/git/gkze/carry.git", enterprise),
    { name: "carry", owner: "gkze" },
  );
  assert.equal(
    parseRemote("https://example.org:8443/gkze/carry.git", enterprise),
    undefined,
  );
});
