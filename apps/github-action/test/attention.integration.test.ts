// Boundary validate and execute the example attention workflow with a stub gh.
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
const marker = "<!-- carry:attention -->";
const runUrl = (id: string) =>
  `https://github.com/owner/repo/actions/runs/${id}`;

const IssueRecord = Schema.Struct({
  body: Schema.String,
  number: Schema.Number,
  pull_request: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  state: Schema.Literals(["closed", "open"]),
  state_reason: Schema.optional(Schema.String),
  title: Schema.String,
  user: Schema.Struct({ login: Schema.String }),
});
const FakeState = Schema.Struct({
  issues: Schema.Array(IssueRecord),
  nextNumber: Schema.Number,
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
    path.join(root, "examples/github/attention.yml"),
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
  if (route !== "repos/owner/repo/issues" || params.get("state") !== "all" ||
      params.get("creator") !== "github-actions[bot]") process.exit(1);
  const pages = state.issues.length > 1
    ? [state.issues.slice(0, 1), state.issues.slice(1)] : [state.issues];
  save(paginate && slurp ? pages : state.issues);
}
if (method === "POST" && url === "repos/owner/repo/issues") {
  const item = { body: body.body, number: state.nextNumber++, state: "open",
    title: body.title, user: { login: "github-actions[bot]" } };
  state.issues.push(item);
  save(item);
}
const match = /^repos\\/owner\\/repo\\/issues\\/([0-9]+)$/u.exec(url);
if (method === "PATCH" && match !== null) {
  const item = state.issues.find((entry) => entry.number === Number(match[1]));
  if (item === undefined) process.exit(1);
  for (const key of ["title", "body", "state", "state_reason"])
    if (body[key] !== undefined) item[key] = body[key];
  save(item);
}
process.exit(1);
`;

const issueByNumber = (state: FakeState, number: number) => {
  const found = state.issues.find((entry) => entry.number === number);
  assert.ok(found !== undefined);
  return found;
};

const createHarness = async (script: string) => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "carry-attention-"));
  const binDir = path.join(temp, "bin");
  const statePath = path.join(temp, "state.json");
  await fs.mkdir(binDir);
  await fs.writeFile(path.join(binDir, "gh"), fakeGhSource, { mode: 0o755 });
  const run = async (held: string, dropped: string, runId: string) => {
    await exec("bash", ["-c", script], {
      env: {
        ...process.env,
        CARRY_DROPPED: dropped,
        CARRY_HELD: held,
        FAKE_GH_STATE: statePath,
        GH_TOKEN: "test-token",
        GITHUB_REPOSITORY: "owner/repo",
        GITHUB_RUN_ID: runId,
        GITHUB_SERVER_URL: "https://github.com",
        PATH: [
          binDir,
          path.dirname(process.execPath),
          process.env["PATH"] ?? "",
        ].join(path.delimiter),
      },
    });
    return Schema.decodeUnknownSync(FakeState)(
      JSON.parse(await fs.readFile(statePath, "utf8")),
    );
  };
  const seed = (state: FakeState) =>
    fs.writeFile(statePath, JSON.stringify(state));
  return {
    cleanup: () => fs.rm(temp, { force: true, recursive: true }),
    run,
    seed,
    temp,
  };
};

const seededIssues: FakeState = {
  issues: [
    {
      body: `${marker}\nspoofed`,
      number: 1,
      state: "open",
      title: "Spoof",
      user: { login: "attacker" },
    },
    {
      body: `${marker}\npr`,
      number: 2,
      pull_request: {},
      state: "open",
      title: "Bot PR",
      user: { login: "github-actions[bot]" },
    },
  ],
  nextNumber: 3,
  requests: [],
};

await test("attention workflow enforces least-privilege reusable workflow contract", async () => {
  const workflow = await loadWorkflow();
  const { inputs } = workflow.on.workflow_call;
  assert.deepEqual(Object.keys(inputs).toSorted(), ["dropped", "held"]);
  for (const name of ["held", "dropped"] as const)
    assert.deepEqual(
      {
        default: inputs[name]?.default,
        required: inputs[name]?.required,
        type: inputs[name]?.type,
      },
      { default: "", required: false, type: "string" },
    );
  assert.deepEqual(workflow.permissions, {});
  assert.deepEqual(Object.keys(workflow.jobs), ["attention"]);
  const job = workflow.jobs["attention"];
  assert.ok(job !== undefined);
  assert.deepEqual(job.permissions, { issues: "write" });
  assert.deepEqual(job.concurrency, {
    "cancel-in-progress": false,
    group: "carry-attention",
  });
  assert.equal(job.steps.length, 1);
  const [step] = job.steps;
  assert.ok(step !== undefined);
  assert.ok(step.run !== undefined);
  assert.equal(step.uses, undefined);
  assert.equal(step.shell, "bash");
  assert.deepEqual(step.env, {
    CARRY_DROPPED: "${{ inputs.dropped }}",
    CARRY_HELD: "${{ inputs.held }}",
    GH_TOKEN: "${{ github.token }}",
  });
  assert.doesNotMatch(step.run, /\$\{\{/u);
  assert.match(step.run, /\bgh api\b/u);
  assert.match(step.run, /--input -/u);
});

await test("attention script manages one bot issue safely across lifecycle states", async () => {
  const workflow = await loadWorkflow();
  const script = workflow.jobs["attention"]?.steps[0]?.run;
  assert.ok(script !== undefined);
  const harness = await createHarness(script);
  try {
    await harness.seed({ issues: [], nextNumber: 1, requests: [] });
    const clean = await harness.run("", "", "100");
    assert.equal(clean.issues.length, 0);
    assert.deepEqual(
      clean.requests.map(({ method }) => method),
      ["GET"],
    );

    await harness.seed(seededIssues);
    const created = await harness.run("alpha", "", "101");
    assert.equal(issueByNumber(created, 1).body, `${marker}\nspoofed`);
    assert.equal(issueByNumber(created, 2).body, `${marker}\npr`);
    const opened = issueByNumber(created, 3);
    assert.equal(opened.state, "open");
    assert.ok(opened.body.includes(marker) && opened.body.includes("`alpha`"));
    assert.ok(opened.body.includes(runUrl("101")));

    const pwned = path.join(harness.temp, "pwned");
    const updated = await harness.run(
      ` alpha , $(touch ${pwned}) , alpha `,
      "beta,`tick`\ninjected",
      "102",
    );
    await assert.rejects(fs.stat(pwned));
    assert.equal(updated.issues.length, 3);
    const current = issueByNumber(updated, 3);
    assert.ok(current.body.includes(`\`$(touch ${pwned})\``));
    assert.ok(current.body.includes("`` `tick` injected ``"));
    assert.equal(current.body.match(/`alpha`/gu)?.length, 1);

    const closed = await harness.run("", " , ", "103");
    const resolved = issueByNumber(closed, 3);
    assert.equal(resolved.state, "closed");
    assert.equal(resolved.state_reason, "completed");
    assert.ok(resolved.body.includes(marker));

    const beforeNoop = closed.requests.length;
    const noop = await harness.run("", "", "104");
    assert.deepEqual(
      noop.requests.slice(beforeNoop).map(({ method }) => method),
      ["GET"],
    );

    const reopened = await harness.run("", "gamma", "105");
    assert.equal(reopened.issues.length, 3);
    const active = issueByNumber(reopened, 3);
    assert.equal(active.state, "open");
    assert.equal(active.state_reason, "reopened");
    assert.ok(active.body.includes("`gamma`"));
    assert.ok(active.body.includes(runUrl("105")));
  } finally {
    await harness.cleanup();
  }
});
