import { Effect, Redacted, Schema } from "effect";

import { WorkflowFile } from "@carry/domain/workflows";
import type { WorkflowTarget } from "@carry/engine/workflow-policy";
import { workflowOutcome } from "@carry/engine/workflow-policy";

import { parseRemote } from "./remote";

const logLimit = 16_384;
const headers = (token?: Redacted.Redacted) => ({
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2026-03-10",
  ...(token === undefined
    ? {}
    : { Authorization: `Bearer ${Redacted.value(token)}` }),
});

export class HttpFailureError extends Error {
  public readonly status: number;
  public constructor(status: number, route: string) {
    super(`GitHub ${route} answered HTTP ${String(status)}`);
    this.name = "HttpFailureError";
    this.status = status;
  }
}

export const api =
  (repo: string, token?: Redacted.Redacted) => (route: string, body?: string) =>
    Effect.tryPromise({
      catch: (cause) =>
        cause instanceof HttpFailureError
          ? cause
          : `GitHub ${route} failed: ${String(cause)}`,
      try: async (signal) => {
        const response = await fetch(
          `https://api.github.com/repos/${repo}/${route}`,
          {
            headers: { ...headers(token), "Content-Type": "application/json" },
            redirect: "error",
            signal,
            ...(body === undefined ? {} : { body, method: "POST" }),
          },
        );
        if (!response.ok) throw new HttpFailureError(response.status, route);
        return response.json();
      },
    });

export const listWorkflows = (
  upstream: { readonly url: string; readonly branch: string },
  token?: Redacted.Redacted,
) =>
  Effect.gen(function* () {
    const repo = parseRemote(upstream.url, new URL("https://github.com"));
    if (repo === undefined)
      return yield* Effect.fail(
        "Workflow discovery requires a github.com upstream",
      );
    const entries = yield* api(
      `${repo.owner}/${repo.name}`,
      token,
    )(
      `contents/.github/workflows?ref=${encodeURIComponent(upstream.branch)}`,
    ).pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(
          Schema.Array(
            Schema.Struct({ name: Schema.String, type: Schema.String }),
          ),
        ),
      ),
    );
    return entries
      .filter(
        (entry) => entry.type === "file" && Schema.is(WorkflowFile)(entry.name),
      )
      .map((entry) => entry.name)
      .toSorted();
  });

const runSchema = Schema.Struct({
  conclusion: Schema.NullOr(Schema.String),
  event: Schema.String,
  head_branch: Schema.NullOr(Schema.String),
  head_sha: Schema.String,
  path: Schema.String,
  status: Schema.String,
});
const jobsSchema = Schema.Struct({
  jobs: Schema.Array(
    Schema.Struct({
      conclusion: Schema.NullOr(Schema.String),
      id: Schema.Int,
      name: Schema.String,
    }),
  ),
});

const failureLog = (repo: string, token: Redacted.Redacted, id: number) =>
  Effect.gen(function* () {
    const result = yield* api(
      repo,
      token,
    )(`actions/runs/${String(id)}/jobs?per_page=100`).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(jobsSchema)),
    );
    const job = result.jobs.find((item) => item.conclusion === "failure");
    if (job === undefined) return "No failed job log available";
    return yield* Effect.tryPromise({
      catch: () => job.name,
      try: async (signal) => {
        const response = await fetch(
          `https://api.github.com/repos/${repo}/actions/jobs/${String(
            job.id,
          )}/logs`,
          { headers: headers(token), signal },
        );
        if (!response.ok || response.body === null) return job.name;
        let tail = "";
        await response.body.pipeThrough(new TextDecoderStream()).pipeTo(
          new WritableStream<string>({
            write(chunk) {
              tail = (tail + chunk).slice(-logLimit);
            },
          }),
        );
        return `${job.name}\n${tail}`;
      },
    });
  }).pipe(Effect.orElseSucceed(() => "Failed job log unavailable"));

export const observe = (
  repo: string,
  token: Redacted.Redacted,
  target: WorkflowTarget & { readonly id: number },
) =>
  Effect.gen(function* () {
    const { id } = target;
    const url = `https://github.com/${repo}/actions/runs/${String(id)}`;
    for (;;) {
      const run = yield* api(
        repo,
        token,
      )(`actions/runs/${String(id)}`).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(runSchema)),
      );
      const outcome = workflowOutcome(target, run);
      if (outcome === "pass") return { _tag: "Passed" } as const;
      if (outcome === "fail")
        return {
          _tag: "Failed",
          command: ["workflow", target.file],
          exitCode: 1,
          output: `${url}\n${yield* failureLog(repo, token, id)}`,
        } as const;
      if (outcome === "terminal")
        return {
          _tag: "Terminal",
          reason: `${url}: ${String(run.conclusion)}`,
        } as const;
      if (outcome === "stop")
        return yield* Effect.fail(
          `Unexpected workflow identity or conclusion: ${url} ${String(
            run.conclusion,
          )}`,
        );
      yield* Effect.sleep("10 seconds");
    }
  });
