// Boundary exercise GitHub release REST flows with a stub transport.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Redacted } from "effect";

import { createGitHubRelease, updateMajorTag } from "@carry/dev/release";
import type { RestRequest, RestResponse, SendRest } from "@carry/dev/release";

interface Call {
  readonly body: string | undefined;
  readonly method: string;
  readonly url: string;
}

const jsonResponse = (status: number, body: unknown): RestResponse => ({
  ok: status >= 200 && status < 300,
  status,
  text: () => Promise.resolve(JSON.stringify(body)),
});

const token = Redacted.make("test-token");

await test("createGitHubRelease is idempotent when the release already exists", async () => {
  const calls: Call[] = [];
  const send: SendRest = (url: string, request: RestRequest) => {
    calls.push({ body: request.body, method: request.method, url });
    return Promise.resolve(jsonResponse(200, { id: 1 }));
  };
  const outcome = await Effect.runPromise(
    createGitHubRelease({
      apiUrl: "https://api.github.com",
      repository: "gkze/carry",
      send,
      tag: "v1.2.3",
      token,
    }),
  );
  assert.deepEqual(outcome, { _tag: "AlreadyExists", tag: "v1.2.3" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.method, "GET");
});

await test("createGitHubRelease creates a release when GET returns 404", async () => {
  const calls: Call[] = [];
  const send: SendRest = (url: string, request: RestRequest) => {
    calls.push({ body: request.body, method: request.method, url });
    if (request.method === "GET") return Promise.resolve(jsonResponse(404, {}));
    return Promise.resolve(jsonResponse(201, { id: 2 }));
  };
  const outcome = await Effect.runPromise(
    createGitHubRelease({
      apiUrl: "https://api.github.com",
      repository: "gkze/carry",
      send,
      tag: "v1.2.3",
      token,
    }),
  );
  assert.deepEqual(outcome, { _tag: "Created", tag: "v1.2.3" });
  assert.deepEqual(
    calls.map(({ method }) => method),
    ["GET", "POST"],
  );
  assert.deepEqual(JSON.parse(calls[1]?.body ?? "{}"), {
    generate_release_notes: true,
    name: "v1.2.3",
    tag_name: "v1.2.3",
  });
});

await test("updateMajorTag creates the ref when PATCH returns 422", async () => {
  const calls: Call[] = [];
  const send: SendRest = (url: string, request: RestRequest) => {
    calls.push({ body: request.body, method: request.method, url });
    if (url.endsWith("/git/tags"))
      return Promise.resolve(jsonResponse(201, { sha: "tag-sha-1" }));
    if (request.method === "PATCH")
      return Promise.resolve(jsonResponse(422, { message: "not found" }));
    return Promise.resolve(jsonResponse(201, { ref: "refs/tags/v1" }));
  };
  const result = await Effect.runPromise(
    updateMajorTag({
      apiUrl: "https://api.github.com",
      repository: "gkze/carry",
      send,
      sha: "commit-sha-1",
      tag: "v1.4.0",
      token,
    }),
  );
  assert.deepEqual(result, { major: "v1", sha: "tag-sha-1", tag: "v1.4.0" });
  assert.deepEqual(
    calls.map(({ method }) => method),
    ["POST", "PATCH", "POST"],
  );
  assert.deepEqual(JSON.parse(calls[2]?.body ?? "{}"), {
    ref: "refs/tags/v1",
    sha: "tag-sha-1",
  });
});
