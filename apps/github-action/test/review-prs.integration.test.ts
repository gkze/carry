// Boundary validate and execute the example review-prs workflow with a stub gh.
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

const PullRecord = Schema.Struct({
  base: Schema.Struct({ ref: Schema.String }),
  body: Schema.String,
  head: Schema.Struct({ ref: Schema.String }),
  number: Schema.Number,
  state: Schema.Literals(["closed", "open"]),
  title: Schema.String,
  user: Schema.Struct({ login: Schema.String }),
});
const FakeState = Schema.Struct({
  nextNumber: Schema.Number,
  pulls: Schema.Array(PullRecord),
  requests: Schema.Array(
    Schema.Struct({ endpoint: Schema.String, method: Schema.String }),
  ),
});
type FakeState = typeof FakeState.Type;

const WorkflowStep = Schema.Struct({
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  name: Schema.String,
  run: Schema.optional(Schema.String),
  shell: Schema.optional(Schema.String),
  uses: Schema.optional(Schema.String),
});
const WorkflowJob = Schema.Struct({
  concurrency: Schema.Record(Schema.String, Schema.Unknown),
  permissions: Schema.Record(Schema.String, Schema.String),
  steps: Schema.Array(WorkflowStep),
});
const WorkflowInput = Schema.Struct({
  default: Schema.String,
  description: Schema.String,
  required: Schema.Boolean,
  type: Schema.String,
});
const WorkflowDocument = Schema.Struct({
  jobs: Schema.Record(Schema.String, WorkflowJob),
  on: Schema.Struct({
    workflow_call: Schema.Struct({
      inputs: Schema.Record(Schema.String, WorkflowInput),
    }),
  }),
  permissions: Schema.Record(Schema.String, Schema.String),
});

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
    path.join(root, "examples/github/review-prs.yml"),
    "utf8",
  );
  return Schema.decodeUnknownSync(WorkflowDocument)(YAML.parse(raw));
};

const fakeGhSource = `#!/usr/bin/env bun
import fs from "node:fs";
const args = process.argv.slice(2);
if (args[0] !== "api" || !process.env.GH_TOKEN) process.exit(1);
let method = "GET", paginate = false, slurp = false, input = false, url = "";
for (let i = 1; i < args.length; i += 1) {
  const a = args[i];
  if (a === "--method") method = args[++i] ?? "";
  else if (a === "--paginate") paginate = true;
  else if (a === "--slurp") slurp = true;
  else if (a === "--input") {
    if (args[++i] !== "-") process.exit(1);
    input = true;
  } else if (a.startsWith("-")) process.exit(1);
  else url = a;
}
const file = process.env.FAKE_GH_STATE;
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const body = input ? JSON.parse(fs.readFileSync(0, "utf8")) : undefined;
state.requests.push({ endpoint: url, method });
const save = (out) => {
  fs.writeFileSync(file, JSON.stringify(state));
  process.stdout.write(JSON.stringify(out));
  process.exit(0);
};
if (method === "GET") {
  const [route, query = ""] = url.split("?");
  const params = new URLSearchParams(query);
  if (route !== "repos/owner/repo/pulls" || params.get("state") !== "open") {
    process.exit(1);
  }
  const open = state.pulls.filter((item) => item.state === "open");
  const pages = open.length > 1 ? [open.slice(0, 1), open.slice(1)] : [open];
  save(paginate && slurp ? pages : open);
}
if (method === "POST" && url === "repos/owner/repo/pulls") {
  const pr = {
    number: state.nextNumber++,
    state: "open",
    title: body.title,
    body: body.body,
    head: { ref: body.head },
    base: { ref: body.base },
    user: { login: "github-actions[bot]" },
  };
  state.pulls.push(pr);
  save(pr);
}
const match = /^repos\\/owner\\/repo\\/pulls\\/(\\d+)$/.exec(url);
if (method === "PATCH" && match) {
  const pr = state.pulls.find((item) => item.number === Number(match[1]));
  if (!pr) process.exit(1);
  if (body.title !== undefined) pr.title = body.title;
  if (body.base !== undefined) pr.base = { ref: body.base };
  if (body.body !== undefined) pr.body = body.body;
  if (body.state !== undefined) pr.state = body.state;
  save(pr);
}
process.exit(1);
`;

const createHarness = async (script: string) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "carry-review-prs-"));
  const ghPath = path.join(temp, "gh");
  const statePath = path.join(temp, "state.json");
  await fs.writeFile(ghPath, fakeGhSource, { mode: 0o755 });
  const seed = async (state: FakeState) => {
    await fs.writeFile(statePath, JSON.stringify(state));
  };
  const run = async (reviews: string, clearResolved: string, runId: string) => {
    await exec("bash", ["-c", script], {
      env: {
        ...process.env,
        CARRY_CLEAR_RESOLVED: clearResolved,
        CARRY_REVIEWS: reviews,
        FAKE_GH_STATE: statePath,
        GH_TOKEN: "stub-token",
        GITHUB_REPOSITORY: "owner/repo",
        GITHUB_RUN_ID: runId,
        GITHUB_SERVER_URL: "https://github.com",
        PATH: `${temp}:${process.env["PATH"] ?? ""}`,
      },
    });
    return Schema.decodeUnknownSync(FakeState)(
      JSON.parse(await fs.readFile(statePath, "utf8")),
    );
  };
  const cleanup = () => fs.rm(temp, { force: true, recursive: true });
  return { cleanup, run, seed };
};

const pullByNumber = (state: FakeState, number: number) => {
  const found = state.pulls.find((pull) => pull.number === number);
  assert.ok(found !== undefined, `missing pull request #${String(number)}`);
  return found;
};

await test("review-prs workflow enforces least-privilege contract", async () => {
  const doc = await loadWorkflow();
  assert.deepEqual(doc.permissions, {});
  const job = doc.jobs["review-prs"];
  assert.ok(job !== undefined);
  assert.deepEqual(job.permissions, { "pull-requests": "write" });
  assert.equal(job.steps.length, 1);
  const [step] = job.steps;
  assert.ok(step?.run !== undefined);
  assert.equal(step.uses, undefined);
});

await test("review-prs script opens, updates, and closes bot PRs", async () => {
  const doc = await loadWorkflow();
  const script = doc.jobs["review-prs"]?.steps[0]?.run;
  assert.ok(script !== undefined);
  const harness = await createHarness(script);
  try {
    await harness.seed({
      nextNumber: 2,
      pulls: [
        {
          base: { ref: "main" },
          body: "human PR",
          head: { ref: "feat/x" },
          number: 1,
          state: "open",
          title: "Human PR",
          user: { login: "alice" },
        },
      ],
      requests: [],
    });

    const opened = await harness.run("alpha, beta, alpha", "false", "101");
    const alpha = opened.pulls.find(
      (pull) => pull.head.ref === "carry/review/alpha",
    );
    const beta = opened.pulls.find(
      (pull) => pull.head.ref === "carry/review/beta",
    );
    assert.ok(alpha !== undefined && beta !== undefined);
    assert.equal(alpha.base.ref, "carry/review-base/alpha");
    assert.equal(beta.base.ref, "carry/review-base/beta");
    assert.ok(alpha.body.includes("<!-- carry:review:alpha -->"));
    assert.ok(alpha.body.includes("/actions/runs/101"));

    // Blocked run (clear_resolved=false) updates alpha without closing beta.
    const partial = await harness.run("alpha", "false", "102");
    assert.equal(pullByNumber(partial, alpha.number).state, "open");
    assert.ok(
      pullByNumber(partial, alpha.number).body.includes("/actions/runs/102"),
    );
    assert.equal(pullByNumber(partial, beta.number).state, "open");

    // Full stack run closes beta and keeps alpha and human PR open.
    const cleared = await harness.run("alpha", "true", "103");
    assert.equal(pullByNumber(cleared, alpha.number).state, "open");
    assert.equal(pullByNumber(cleared, beta.number).state, "closed");
    assert.equal(pullByNumber(cleared, 1).state, "open");
  } finally {
    await harness.cleanup();
  }
});
