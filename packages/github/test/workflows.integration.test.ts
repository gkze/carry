// Boundary atomic dispatch receipts survive a lost response and restart.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import * as BunServices from "@effect/platform-bun/BunServices";
import { Effect, Schema } from "effect";

import { Sha } from "@carry/domain/identifiers";
import { HttpFailureError } from "@carry/github/workflow-api";
import { startWorkflow } from "@carry/github/workflows";

const missing = Effect.sync((): string | undefined => undefined);
const fixture = async (
  exercise: (input: Parameters<typeof startWorkflow>[0]) => Promise<void>,
) => {
  const journal = await mkdtemp(path.join(tmpdir(), "carry-workflow-"));
  try {
    await exercise({
      commit: Schema.decodeSync(Sha)("a".repeat(40)),
      file: "ci.yml",
      forkRemote: "origin",
      journal,
      repository: journal,
      timeoutMinutes: 1,
      upstreamUrl: "https://github.com/base/repo",
    });
  } finally {
    await rm(journal, { force: true, recursive: true });
  }
};

const execute = (
  input: Parameters<typeof startWorkflow>[0],
  host: Parameters<typeof startWorkflow>[2],
  repo = "owner/test",
) =>
  Effect.runPromise(
    startWorkflow(input, repo, host).pipe(Effect.provide(BunServices.layer)),
  );

await test("recover a lost dispatch once and reuse its recorded ID", () =>
  fixture(async (input) => {
    let posts = 0;
    let stages = 0;
    let reads = 0;
    const resume = (repo = "owner/test") =>
      execute(
        input,
        {
          branch: () => ({
            create: Effect.sync(() => {
              stages += 1;
            }),
            read: missing,
            remove: Effect.void,
          }),
          request: (route, body) => {
            if (body !== undefined) {
              posts += 1;
              return Effect.fail("lost response");
            }
            assert.match(route, /branch=carry%2Fverify%2F/u);
            reads += 1;
            return Effect.succeed({ workflow_runs: [{ id: 123 }] });
          },
        },
        repo,
      );
    await assert.rejects(resume("Owner/Test"), /lost response/u);
    const first = await resume();
    assert.equal(first.branch.startsWith("carry/verify/"), true);
    assert.equal(first.id, 123);
    assert.deepEqual(await resume(), first);
    assert.deepEqual(
      { posts, reads, stages },
      { posts: 1, reads: 1, stages: 1 },
    );
  }));

await test("resume after a lost push response reuses the same ref", () =>
  fixture(async (input) => {
    const refs = new Map<string, string>();
    const resume = () =>
      execute(input, {
        branch: (name) => ({
          create: Effect.sync(() => refs.set(name, input.commit)).pipe(
            Effect.andThen(Effect.fail("lost push reply")),
          ),
          read: Effect.sync(() => refs.get(name)),
          remove: Effect.void,
        }),
        request: () => Effect.succeed({ workflow_run_id: 21 }),
      });
    await assert.rejects(resume(), /lost push reply/u);
    const resumed = await resume();
    assert.equal(refs.get(resumed.branch), input.commit);
    assert.equal(refs.size, 1);
  }));

await test("a rejected dispatch cleans up and cannot be resubmitted", () =>
  fixture(async (input) => {
    let posts = 0;
    let exists = false;
    const resume = () =>
      execute(input, {
        branch: () => ({
          create: Effect.sync(() => {
            exists = true;
          }),
          read: missing,
          remove: Effect.sync(() => {
            exists = false;
          }),
        }),
        request: (route) => {
          posts += 1;
          return Effect.fail(new HttpFailureError(422, route));
        },
      });
    await assert.rejects(resume(), /HTTP 422/u);
    assert.equal(exists, false);
    await assert.rejects(resume(), /HTTP 422/u);
    assert.equal(posts, 1);
  }));

await test("only matching receipts wait for an in-flight dispatch", () =>
  fixture(async (input) => {
    const started = Promise.withResolvers<boolean>();
    const release = Promise.withResolvers<boolean>();
    let posts = 0;
    const check = (file: string) =>
      execute(
        { ...input, file },
        {
          branch: () => ({
            create: Effect.void,
            read: missing,
            remove: Effect.void,
          }),
          request: () =>
            Effect.promise(async () => {
              posts += 1;
              if (file === input.file) {
                started.resolve(true);
                await release.promise;
              }
              return { workflow_run_id: file === input.file ? 10 : 11 };
            }),
        },
      );
    const first = check(input.file);
    await started.promise;
    const duplicate = check(input.file);
    try {
      assert.equal((await check("other.yml")).id, 11);
    } finally {
      release.resolve(true);
    }
    assert.deepEqual(await duplicate, await first);
    assert.equal(posts, 2);
  }));
