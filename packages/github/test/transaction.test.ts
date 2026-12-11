import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { after, test } from "node:test";

import * as BunServices from "@effect/platform-bun/BunServices";
import { Effect, Redacted, Result, Schema } from "effect";

import { RunId, Sha } from "@carry/domain/identifiers";
import { RefTransaction } from "@carry/engine/transaction";
import type { RefChange } from "@carry/engine/transaction";
import { parseRemote } from "@carry/github/remote";
import { selectTransaction } from "@carry/github/select";
import { github } from "@carry/github/transaction";
import type { Send } from "@carry/github/transaction";
import {
  createRepositories,
  git,
  removeRepositories,
} from "@carry/testing/fixture";

process.env["GIT_CONFIG_GLOBAL"] = "/dev/null";

const repositories = await createRepositories();
after(() => removeRepositories(repositories));

await test("parses GitHub remotes on the configured host only", () => {
  for (const url of [
    "https://github.com/gkze/carry.git",
    "git@github.com:gkze/carry.git",
    "git@GitHub.com:gkze/carry.git",
  ])
    assert.deepEqual(parseRemote(url, "github.com"), {
      name: "carry",
      owner: "gkze",
    });
  assert.equal(
    parseRemote("https://example.com/gkze/carry", "github.com"),
    undefined,
  );
  assert.equal(parseRemote("/tmp/fork.git", "github.com"), undefined);
});

const sha = Schema.decodeUnknownSync(Sha);

const Body = Schema.Struct({
  query: Schema.String,
  variables: Schema.Record(Schema.String, Schema.Unknown),
});

const RefUpdates = Schema.Struct({
  input: Schema.Struct({
    refUpdates: Schema.Array(
      Schema.Struct({ afterOid: Schema.String, name: Schema.String }),
    ),
  }),
});

/** A fake HTTP response with the given status and JSON body. */
const reply = (status: number, value: unknown) =>
  Promise.resolve({
    json: () => Promise.resolve(value),
    ok: status < 300,
    status,
  });

type Behaviour = "honest" | "http-error" | "no-data" | "ignores-update";

/**
 * A stand-in for GitHub's GraphQL API over an in-memory ref table: it answers
 * aliased ref reads, paginated prefix listings, and `updateRefs`, misbehaving
 * as `behaviour` says.
 */
const fakeGitHub = (refs: Map<string, string>, behaviour: Behaviour) => {
  const requests: (typeof Body.Type)[] = [];
  const send: Send = (_, request) => {
    const body = Schema.decodeUnknownSync(Schema.fromJsonString(Body))(
      request.body,
    );
    requests.push(body);
    if (behaviour === "http-error") return reply(502, {});
    if (body.query.startsWith("mutation")) {
      if (behaviour === "no-data") return reply(200, { data: null });
      if (behaviour === "honest")
        for (const update of Schema.decodeUnknownSync(RefUpdates)(
          body.variables,
        ).input.refUpdates)
          if (/^0+$/u.test(update.afterOid)) refs.delete(update.name);
          else refs.set(update.name, update.afterOid);
      return reply(200, { data: { updateRefs: { clientMutationId: null } } });
    }
    if (body.query.includes("refPrefix")) {
      const prefix = String(body.variables["prefix"]);
      const first = Number(body.variables["first"]);
      const offset = Number(body.variables["after"] ?? 0);
      const all = [...refs]
        .filter(([name]) => name.startsWith(prefix))
        .toSorted(([left], [right]) => left.localeCompare(right));
      const page = all.slice(offset, offset + first);
      return reply(200, {
        data: {
          repository: {
            refs: {
              nodes: page.map(([name, oid]) => ({
                name: name.slice(prefix.length),
                target: { oid },
              })),
              pageInfo: {
                endCursor: String(offset + page.length),
                hasNextPage: offset + page.length < all.length,
              },
            },
          },
        },
      });
    }
    const fields: Record<string, unknown> = { id: "R_1" };
    for (const [key, value] of Object.entries(body.variables))
      if (/^q\d+$/u.test(key)) {
        const oid = refs.get(String(value));
        fields[key] = oid === undefined ? null : { target: { oid } };
      }
    return reply(200, { data: { repository: fields } });
  };
  return { requests, send };
};

/** A bare repository laid out like a server path, for the staging push. */
const server = path.join(repositories.root, "server");
const serverRepository = path.join(server, "gkze/fork.git");
await fs.mkdir(path.join(server, "gkze"), { recursive: true });
await git(repositories.root, "init", "--quiet", "--bare", serverRepository);
const upstream = sha(await git(repositories.upstreamWork, "rev-parse", "HEAD"));
await git(
  repositories.checkout,
  "fetch",
  "--quiet",
  repositories.upstream,
  "main",
);

const transactionFor = (send: Send) =>
  github({
    endpoint: "https://api.example/graphql",
    repository: repositories.checkout,
    send,
    serverUrl: `file://${server}`,
    staging: "refs/carry/staging/r1",
    target: { name: "fork", owner: "gkze" },
    token: Redacted.make("secret"),
  });

const applyWith = (send: Send, changes: readonly RefChange[]) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* RefTransaction;
      return yield* service.apply(changes).pipe(Effect.result);
    }).pipe(
      Effect.provideService(RefTransaction, transactionFor(send)),
      Effect.provide(BunServices.layer),
    ),
  );

const stagingRefs = async () =>
  (await git(serverRepository, "for-each-ref", "--format=%(refname)"))
    .split("\n")
    .filter((name) => name.startsWith("refs/carry/staging/"));

await test("stages objects, then moves every ref in one leased mutation", async () => {
  const refs = new Map([["refs/heads/patch", upstream]]);
  const { requests, send } = fakeGitHub(refs, "honest");
  const result = await applyWith(send, [
    { ref: "refs/heads/published", to: upstream },
    { expected: upstream, ref: "refs/heads/patch", to: upstream },
    { expected: upstream, ref: "refs/carry/backups/old" },
  ]);
  assert.ok(Result.isSuccess(result));
  assert.equal(refs.get("refs/heads/published"), upstream);
  const mutation = requests.find(({ query }) => query.startsWith("mutation"));
  assert.ok(mutation !== undefined);
  assert.deepEqual(mutation.variables, {
    input: {
      refUpdates: [
        {
          afterOid: upstream,
          beforeOid: "0".repeat(40),
          force: true,
          name: "refs/heads/published",
        },
        {
          afterOid: upstream,
          beforeOid: upstream,
          force: true,
          name: "refs/heads/patch",
        },
        {
          afterOid: "0".repeat(40),
          beforeOid: upstream,
          force: true,
          name: "refs/carry/backups/old",
        },
        {
          afterOid: "0".repeat(40),
          beforeOid: upstream,
          force: true,
          name: "refs/carry/staging/r1/0",
        },
        {
          afterOid: "0".repeat(40),
          beforeOid: upstream,
          force: true,
          name: "refs/carry/staging/r1/1",
        },
      ],
      repositoryId: "R_1",
    },
  });
  assert.ok(requests.every(({ query }) => !query.includes("secret")));
});

await test("an HTTP failure is a forge error", async () => {
  const { send } = fakeGitHub(new Map(), "http-error");
  const result = await applyWith(send, [
    { ref: "refs/heads/published", to: upstream },
  ]);
  assert.ok(Result.isFailure(result));
  assert.equal(result.failure._tag, "ForgeError");
  assert.match(JSON.stringify(result.failure), /HTTP 502/u);
});

await test("a reply without the mutation's result rejects and unstages", async () => {
  /* The fake API leaves earlier tests' staging refs on the server. */
  for (const ref of await stagingRefs())
    await git(serverRepository, "update-ref", "-d", ref);
  const { send } = fakeGitHub(new Map(), "no-data");
  const result = await applyWith(send, [
    { ref: "refs/heads/published", to: upstream },
  ]);
  assert.ok(Result.isFailure(result));
  assert.equal(result.failure._tag, "PromotionRejected");
  assert.deepEqual(await stagingRefs(), []);
});

await test("a success reply whose refs did not move is rejected", async () => {
  const { send } = fakeGitHub(new Map(), "ignores-update");
  const result = await applyWith(send, [
    { ref: "refs/heads/published", to: upstream },
  ]);
  assert.ok(Result.isFailure(result));
  assert.equal(result.failure._tag, "PromotionRejected");
  assert.match(JSON.stringify(result.failure), /do not hold their new values/u);
});

await test("listing follows every page of a prefix", async () => {
  const refs = new Map([
    ...Array.from({ length: 205 }, (_, index): [string, string] => [
      `refs/carry/backups/${String(index).padStart(3, "0")}`,
      upstream,
    ]),
    ["refs/heads/other", upstream],
  ]);
  const { send } = fakeGitHub(refs, "honest");
  const listed = await Effect.runPromise(
    transactionFor(send).list("refs/carry/backups/"),
  );
  assert.equal(listed.size, 205);
  assert.equal(listed.get("refs/carry/backups/204"), upstream);
});

/** Select a transaction for the fixture fork and resolve it. */
const select = (requireAtomic: boolean) =>
  Effect.runPromise(
    selectTransaction({
      endpoint: "https://api.github.com/graphql",
      remote: repositories.fork,
      repository: repositories.checkout,
      requireAtomic,
      run: Schema.decodeUnknownSync(RunId)("r1"),
      serverUrl: "https://github.com",
      token: Redacted.make("secret"),
    }).pipe(
      Effect.flatMap((layer) =>
        Effect.gen(function* () {
          return yield* RefTransaction;
        }).pipe(Effect.provide(layer)),
      ),
      Effect.result,
      Effect.provide(BunServices.layer),
    ),
  );

await test("selection fails closed when atomicity is required", async () => {
  const refused = await select(true);
  assert.ok(Result.isFailure(refused));
  assert.equal(refused.failure._tag, "PromotionRejected");
  const fallback = await select(false);
  assert.ok(Result.isSuccess(fallback));
  assert.equal(fallback.success.guarantee, "checked");
});
