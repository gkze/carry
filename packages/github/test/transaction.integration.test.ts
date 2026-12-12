// Boundary GraphQL is fake, but Git staging and leases are real.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import * as BunServices from "@effect/platform-bun/BunServices";
import { Effect, Redacted, Result, Schema } from "effect";

import { Sha } from "@carry/domain/identifiers";
import { RefTransaction } from "@carry/engine/transaction";
import type { RefChange } from "@carry/engine/transaction";
import { github } from "@carry/github/transaction";
import type { Send } from "@carry/github/transaction";
import { repositoryTest, git } from "@carry/testing/fixture";
import type { Repositories } from "@carry/testing/fixture";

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

const setup = async (repositories: Repositories) => {
  /** A bare repository laid out like a server path, for the staging push. */
  const server = path.join(repositories.root, "server");
  const serverRepository = path.join(server, "gkze/fork.git");
  await fs.mkdir(path.join(server, "gkze"), { recursive: true });
  await git(repositories.root, "init", "--quiet", "--bare", serverRepository);
  const upstream = sha(
    await git(repositories.upstreamWork, "rev-parse", "HEAD"),
  );
  await git(
    repositories.checkout,
    "fetch",
    "--quiet",
    repositories.upstream,
    "main",
  );

  /**
   * Stand-in for GitHub GraphQL backed by `serverRepository` on disk. Reads and
   * listings go over Git because GraphQL hides custom namespaces like
   * `refs/carry/backups/`.
   */
  const fakeGitHub = (behaviour: Behaviour) => {
    const requests: (typeof Body.Type)[] = [];
    const send: Send = async (_, request) => {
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
            await git(
              serverRepository,
              "update-ref",
              ...(/^0+$/u.test(update.afterOid)
                ? ["-d", update.name]
                : [update.name, update.afterOid]),
            );
        return reply(200, { data: { updateRefs: { clientMutationId: null } } });
      }
      return reply(200, { data: { repository: { id: "R_1" } } });
    };
    return { requests, send };
  };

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

  return {
    applyWith,
    fakeGitHub,
    serverRepository,
    stagingRefs,
    transactionFor,
    upstream,
  };
};

await repositoryTest(
  "stages objects, then moves every ref in one leased mutation",
  async (repositories) => {
    const { serverRepository, upstream, applyWith, fakeGitHub } =
      await setup(repositories);
    await git(
      repositories.checkout,
      "push",
      "--quiet",
      serverRepository,
      `${upstream}:refs/heads/patch`,
      `${upstream}:refs/carry/backups/old`,
    );
    const { requests, send } = fakeGitHub("honest");
    const result = await applyWith(send, [
      { ref: "refs/heads/published", to: upstream },
      { expected: upstream, ref: "refs/heads/patch", to: upstream },
      { ref: "refs/carry/backups/new", to: upstream },
      { expected: upstream, ref: "refs/carry/backups/old" },
    ]);
    assert.ok(Result.isSuccess(result));
    assert.equal(
      await git(serverRepository, "rev-parse", "refs/heads/published"),
      upstream,
    );
    assert.equal(
      await git(serverRepository, "rev-parse", "refs/carry/backups/new"),
      upstream,
    );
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
            afterOid: upstream,
            beforeOid: "0".repeat(40),
            force: true,
            name: "refs/carry/backups/new",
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
          {
            afterOid: "0".repeat(40),
            beforeOid: upstream,
            force: true,
            name: "refs/carry/staging/r1/2",
          },
        ],
        repositoryId: "R_1",
      },
    });
    assert.ok(requests.every(({ query }) => !query.includes("secret")));
  },
);

await repositoryTest(
  "an HTTP failure is a forge error",
  async (repositories) => {
    const { upstream, applyWith, fakeGitHub } = await setup(repositories);
    const { send } = fakeGitHub("http-error");
    const result = await applyWith(send, [
      { ref: "refs/heads/published", to: upstream },
    ]);
    assert.ok(Result.isFailure(result));
    assert.equal(result.failure._tag, "ForgeError");
    assert.match(JSON.stringify(result.failure), /HTTP 502/u);
  },
);

await repositoryTest(
  "a reply without the mutation's result rejects and unstages",
  async (repositories) => {
    const { upstream, applyWith, fakeGitHub, stagingRefs } =
      await setup(repositories);

    const { send } = fakeGitHub("no-data");
    const result = await applyWith(send, [
      { ref: "refs/heads/published", to: upstream },
    ]);
    assert.ok(Result.isFailure(result));
    assert.equal(result.failure._tag, "PromotionRejected");
    assert.deepEqual(await stagingRefs(), []);
  },
);

await repositoryTest(
  "a success reply whose refs did not move is rejected",
  async (repositories) => {
    const { upstream, applyWith, fakeGitHub } = await setup(repositories);

    const { send } = fakeGitHub("ignores-update");
    const result = await applyWith(send, [
      { ref: "refs/heads/published", to: upstream },
    ]);
    assert.ok(Result.isFailure(result));
    assert.equal(result.failure._tag, "PromotionRejected");
    assert.match(
      JSON.stringify(result.failure),
      /do not hold their new values/u,
    );
  },
);

await repositoryTest(
  "lists custom-namespace backup refs over Git",
  async (repositories) => {
    const { serverRepository, upstream, fakeGitHub, transactionFor } =
      await setup(repositories);

    const backups = Array.from(
      { length: 12 },
      (_, index) =>
        `${upstream}:refs/carry/backups/${String(index).padStart(3, "0")}`,
    );
    await git(
      repositories.checkout,
      "push",
      "--quiet",
      serverRepository,
      `${upstream}:refs/heads/other`,
      ...backups,
    );
    const { send } = fakeGitHub("honest");
    const listed = await Effect.runPromise(
      transactionFor(send).list("refs/carry/backups/"),
    );
    assert.equal(listed.size, 12);
    assert.equal(listed.get("refs/carry/backups/011"), upstream);
  },
);
