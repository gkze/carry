import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isolated,
  stageDecision,
  definitiveRejection,
} from "@carry/github/verification";

const scope = {
  fork: "git@github.com:acme/app.git",
  target: "acme/sandbox",
  upstream: "https://github.com/base/app",
};
const identity = {
  isFork: false,
  isPrivate: true,
  login: "github-actions[bot]",
  nameWithOwner: "Acme/Sandbox",
};
await test("only a private independent Actions sandbox can stage candidates", () => {
  assert.ok(isolated(scope, identity));
  for (const change of [
    { login: "publisher" },
    { isPrivate: false },
    { isFork: true },
    { nameWithOwner: "another/repo" },
  ])
    assert.ok(!isolated(scope, { ...identity, ...change }));
  for (const change of [
    { push: "git@github.com:acme/sandbox.git" },
    { fork: "https://github.com/ACME/Sandbox.git" },
    { upstream: "git@github.com:Acme/Sandbox.git" },
    { fork: "origin" },
    { upstream: "unknown" },
  ])
    assert.ok(!isolated({ ...scope, ...change }, identity));
});
await test("only a missing prepared ref may be created", () => {
  assert.equal(stageDecision("sha"), "create");
  assert.equal(stageDecision("sha", "sha"), "reuse");
  assert.equal(stageDecision("sha", "other"), "refuse");
});
await test("only definitive dispatch errors authorize terminal cleanup", () => {
  for (const status of [401, 403, 404, 422])
    assert.ok(definitiveRejection(status));
  for (const status of [408, 429, 500, 502, 504])
    assert.ok(!definitiveRejection(status));
});
