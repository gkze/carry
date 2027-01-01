// Boundary validate and execute review-accept.yml with a stub gh CLI.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";
import { promisify } from "node:util";

import { YAML } from "bun";
import { Schema } from "effect";

/* Node supplies a custom promisify overload; its callback returns a handle. */
// oxlint-disable-next-line typescript/strict-void-return
const exec = promisify(execFile);

const WorkflowStep = Schema.Struct({
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  id: Schema.optional(Schema.String),
  name: Schema.String,
  run: Schema.optional(Schema.String),
  shell: Schema.optional(Schema.String),
  uses: Schema.optional(Schema.String),
});
type WorkflowStep = typeof WorkflowStep.Type;
const WorkflowJob = Schema.Struct({
  concurrency: Schema.Record(Schema.String, Schema.Unknown),
  if: Schema.String,
  permissions: Schema.Record(Schema.String, Schema.String),
  steps: Schema.Array(WorkflowStep),
});
const WorkflowDocument = Schema.Struct({
  jobs: Schema.Record(Schema.String, WorkflowJob),
  on: Schema.Struct({
    issue_comment: Schema.Struct({ types: Schema.Array(Schema.String) }),
  }),
  permissions: Schema.Record(Schema.String, Schema.String),
});

const FakeState = Schema.Struct({
  closed: Schema.Array(Schema.Number),
  comments: Schema.Array(Schema.String),
  dispatches: Schema.Array(Schema.String),
  headSha: Schema.String,
  message: Schema.String,
  patchSha: Schema.String,
  reviewSha: Schema.String,
});
type FakeState = typeof FakeState.Type;

const findRepository = async (directory: string): Promise<string> => {
  const markerFile = await fs
    .stat(path.join(directory, ".root"))
    .catch(() => null);
  if (markerFile?.isFile() === true) return directory;
  const parent = path.dirname(directory);
  if (parent === directory) throw new Error("No .root marker found.");
  return findRepository(parent);
};

const loadWorkflow = async () => {
  const root = await findRepository(import.meta.dirname);
  const raw = await fs.readFile(
    path.join(root, "examples/github/review-accept.yml"),
    "utf8",
  );
  return Schema.decodeUnknownSync(WorkflowDocument)(YAML.parse(raw));
};

const fakeGhSource = `#!/usr/bin/env bun
import fs from "node:fs";
const args = process.argv.slice(2);
if (args[0] !== "api" || !process.env.GH_TOKEN) process.exit(1);
let method = "GET", input = false, url = "";
for (let i = 1; i < args.length; i += 1) {
  const a = args[i];
  if (a === "--method") method = args[++i] ?? "";
  else if (a === "--input") {
    if (args[++i] !== "-") process.exit(1);
    input = true;
  } else if (a.startsWith("-")) process.exit(1);
  else url = a;
}
const file = process.env.FAKE_GH_STATE;
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const body = input ? JSON.parse(fs.readFileSync(0, "utf8")) : undefined;
const save = (out) => {
  fs.writeFileSync(file, JSON.stringify(state));
  process.stdout.write(JSON.stringify(out));
  process.exit(0);
};
if (method === "GET" && url === "repos/owner/repo") {
  save({ node_id: "R_kgDO123" });
}
if (method === "GET" && url === "repos/owner/repo/pulls/42") {
  save({
    base: { ref: "carry/review-base/alpha" },
    body: "<!-- carry:review:alpha -->\\nReview proposal",
    head: {
      ref: "carry/review/alpha",
      repo: { full_name: "owner/repo" },
      sha: state.headSha,
    },
    state: "open",
    user: { login: "github-actions[bot]" },
  });
}
const reviewUrl = "repos/owner/repo/git/ref/heads/carry/review/alpha";
if (method === "GET" && url === reviewUrl) {
  save({ object: { sha: state.reviewSha } });
}
const patchUrl = "repos/owner/repo/git/ref/heads/carry/patches/alpha";
if (method === "GET" && url === patchUrl) {
  save({ object: { sha: state.patchSha } });
}
if (method === "GET" && url.startsWith("repos/owner/repo/git/commits/")) {
  save({ message: state.message });
}
if (url === "graphql" && body?.variables?.input?.refUpdates) {
  if (process.env.GH_TOKEN !== "push-token") process.exit(1);
  const [upd] = body.variables.input.refUpdates;
  if (upd.name !== "refs/heads/carry/patches/alpha") process.exit(1);
  if (upd.beforeOid !== state.patchSha) process.exit(1);
  state.patchSha = upd.afterOid;
  save({ data: { updateRefs: { clientMutationId: null } } });
}
if (method === "POST" && url === "repos/owner/repo/issues/42/comments") {
  state.comments.push(body.body);
  save({ id: 1 });
}
if (method === "PATCH" && url === "repos/owner/repo/pulls/42") {
  if (body.state === "closed") state.closed.push(42);
  save({ number: 42, state: body.state });
}
const dispatchUrl =
  "repos/owner/repo/actions/workflows/carry.yml/dispatches";
if (method === "POST" && url === dispatchUrl) {
  state.dispatches.push(body.ref);
  save({});
}
process.exit(1);
`;

const parseOutputs = (text: string) =>
  Object.fromEntries(
    text
      .split(/\r?\n/u)
      .filter(Boolean)
      .map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
      }),
  );

const createHarness = async (steps: readonly WorkflowStep[]) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "carry-accept-"));
  const ghPath = path.join(temp, "gh");
  const statePath = path.join(temp, "state.json");
  const outputPath = path.join(temp, "outputs");
  await fs.writeFile(ghPath, fakeGhSource, { mode: 0o755 });
  await fs.mkdir(path.join(temp, ".carry"), { recursive: true });
  await fs.writeFile(
    path.join(temp, ".carry/config.json"),
    JSON.stringify({
      patches: [{ branch: "carry/patches/alpha", id: "alpha" }],
    }),
  );

  const validateScript = steps[1]?.run ?? "";
  const advanceScript = steps[2]?.run ?? "";
  const finishScript = steps[3]?.run ?? "";

  const runAll = async (state: FakeState, commentBody: string) => {
    await fs.writeFile(statePath, JSON.stringify(state));
    await fs.writeFile(outputPath, "");
    const baseEnv = {
      ...process.env,
      FAKE_GH_STATE: statePath,
      GITHUB_OUTPUT: outputPath,
      GITHUB_REPOSITORY: "owner/repo",
      GITHUB_RUN_ID: "555",
      GITHUB_SERVER_URL: "https://github.com",
      PATH: `${temp}:${process.env["PATH"] ?? ""}`,
    };
    await exec("bash", ["-c", validateScript], {
      cwd: temp,
      env: {
        ...baseEnv,
        COMMENT_BODY: commentBody,
        GH_TOKEN: "read-token",
        PR_NUMBER: "42",
      },
    });
    const out = parseOutputs(await fs.readFile(outputPath, "utf8"));
    await exec("bash", ["-c", advanceScript], {
      cwd: temp,
      env: {
        ...baseEnv,
        AFTER_OID: out["commit"] ?? "",
        BEFORE_OID: out["before_oid"] ?? "",
        GH_TOKEN: "push-token",
        PATCH_BRANCH: out["patch_branch"] ?? "",
        REPO_ID: out["repo_id"] ?? "",
      },
    });
    await exec("bash", ["-c", finishScript], {
      cwd: temp,
      env: {
        ...baseEnv,
        COMMIT_SHA: out["commit"] ?? "",
        DEFAULT_BRANCH: "carry/control",
        GH_TOKEN: "read-token",
        PATCH_BRANCH: out["patch_branch"] ?? "",
        PATCH_ID: out["patch"] ?? "",
        PR_NUMBER: "42",
      },
    });
    return Schema.decodeUnknownSync(FakeState)(
      JSON.parse(await fs.readFile(statePath, "utf8")),
    );
  };
  const cleanup = () => fs.rm(temp, { force: true, recursive: true });
  return { cleanup, runAll };
};

await test("review-accept gates on OWNER /carry accept comment and scopes token", async () => {
  const doc = await loadWorkflow();
  assert.deepEqual(doc.permissions, {});
  assert.deepEqual(doc.on.issue_comment.types, ["created"]);
  const job = doc.jobs["accept"];
  assert.ok(job !== undefined);
  assert.ok(job.if.includes("issue.pull_request != null"));
  assert.ok(job.if.includes("comment.author_association == 'OWNER'"));
  assert.ok(job.if.includes("issue.user.login == 'github-actions[bot]'"));
  assert.ok(job.if.includes("'/carry accept'"));
  assert.deepEqual(job.permissions, {
    actions: "write",
    contents: "read",
    "pull-requests": "write",
  });
  const pushSteps = job.steps.filter((step) =>
    (step.env?.["GH_TOKEN"] ?? "").includes("CARRY_PUSH_TOKEN"),
  );
  assert.equal(pushSteps.length, 1);
});

await test("review-accept advances patch branch and rejects races", async () => {
  const doc = await loadWorkflow();
  const job = doc.jobs["accept"];
  assert.ok(job !== undefined);
  const harness = await createHarness(job.steps);
  const approved = "a".repeat(40);
  const prior = "b".repeat(40);
  try {
    const accepted = await harness.runAll(
      {
        closed: [],
        comments: [],
        dispatches: [],
        headSha: approved,
        message: "feat: adapted alpha\n\nPatch-Id: alpha\n",
        patchSha: prior,
        reviewSha: approved,
      },
      `/carry accept ${approved}`,
    );
    assert.equal(accepted.patchSha, approved);
    assert.deepEqual(accepted.closed, [42]);
    assert.deepEqual(accepted.dispatches, ["carry/control"]);
    assert.equal(accepted.comments.length, 1);

    for (const [overrides, comment] of [
      [{ reviewSha: "c".repeat(40) }, "/carry accept"],
      [{}, `/carry accept ${"d".repeat(40)}`],
      [{ message: "feat: no trailer\n" }, "/carry accept"],
    ] as const) {
      await assert.rejects(
        harness.runAll(
          {
            closed: [],
            comments: [],
            dispatches: [],
            headSha: approved,
            message: "feat: adapted alpha\n\nPatch-Id: alpha\n",
            patchSha: prior,
            reviewSha: approved,
            ...overrides,
          },
          comment,
        ),
      );
    }
  } finally {
    await harness.cleanup();
  }
});
