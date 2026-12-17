import { createHash, randomUUID } from "node:crypto";
import path from "node:path";

import { Config, Effect, FileSystem, Schema, Semaphore } from "effect";

import { writeFileAtomic } from "@carry/engine/files";
import type {
  WorkflowRequest,
  WorkflowVerifier,
} from "@carry/engine/workflows";

import { definitiveRejection, stageDecision } from "./verification";
import { api, HttpFailureError, observe } from "./workflow-api";
import { sandbox } from "./workflow-stage";

const phase = Schema.Union([
  Schema.Struct({ state: Schema.Literal("prepared") }),
  Schema.Struct({ state: Schema.Literal("dispatching") }),
  Schema.Struct({ state: Schema.Literal("rejected"), status: Schema.Int }),
  Schema.Struct({ id: Schema.Int, state: Schema.Literal("submitted") }),
]);
const receipt = Schema.fromJsonString(
  Schema.Struct({
    commit: Schema.String,
    nonce: Schema.String.check(Schema.isPattern(/^[a-f0-9-]{36}$/u)),
    phase,
    repo: Schema.String,
    workflow: Schema.String,
  }),
);
const dispatch = Schema.Struct({ workflow_run_id: Schema.Int });
const runs = Schema.Struct({
  workflow_runs: Schema.Array(Schema.Struct({ id: Schema.Int })),
});

/** Within a locked run, serialize only matching receipts. */
const locks = new Map<
  string,
  { users: number; readonly semaphore: Semaphore.Semaphore }
>();
const exclusive =
  (file: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const entry = locks.get(file) ?? {
          semaphore: Semaphore.makeUnsafe(1),
          users: 0,
        };
        entry.users += 1;
        locks.set(file, entry);
        return entry;
      }),
      (entry) => effect.pipe(entry.semaphore.withPermits(1)),
      (entry) =>
        Effect.sync(() => {
          entry.users -= 1;
          if (entry.users === 0) locks.delete(file);
        }),
    );

interface DispatchHost {
  readonly request: ReturnType<typeof api>;
  readonly branch: (name: string) => {
    readonly create: Effect.Effect<void, unknown>;
    readonly read: Effect.Effect<string | undefined, unknown>;
    readonly remove: Effect.Effect<void, unknown>;
  };
}

const recover = (host: DispatchHost, endpoint: string, branch: string) =>
  Effect.gen(function* () {
    const encoded = encodeURIComponent(branch);
    const listed = yield* host
      .request(`${endpoint}/runs?event=workflow_dispatch&branch=${encoded}`)
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(runs)));
    const [first] = listed.workflow_runs;
    if (first === undefined || listed.workflow_runs.length !== 1)
      return yield* Effect.fail(
        `Uncertain dispatch: ${branch}; inspect GitHub before retrying`,
      );
    return first.id;
  });

const cleanup = (host: DispatchHost, branch: string) =>
  host.branch(branch).remove.pipe(
    Effect.tapError(() =>
      Effect.logWarning(`Check verification branch ${branch} for cleanup`),
    ),
    Effect.ignore,
  );

/** Persist the branch before staging and dispatch intent before the POST. */
export const startWorkflow = (
  input: WorkflowRequest,
  repositoryName: string,
  host: DispatchHost,
) => {
  const repo = repositoryName.toLowerCase();
  const key = createHash("sha256")
    .update(JSON.stringify([repo, input.file, input.commit]))
    .digest("hex");
  const file = path.resolve(input.journal, "workflows", `${key}.json`);
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const prior = (yield* fs.exists(file))
      ? yield* fs
          .readFileString(file)
          .pipe(Effect.flatMap(Schema.decodeUnknownEffect(receipt)))
      : undefined;
    if (
      prior !== undefined &&
      (prior.repo !== repo ||
        prior.commit !== input.commit ||
        prior.workflow !== input.file)
    )
      return yield* Effect.fail("Workflow receipt identity mismatch");
    const nonce = prior?.nonce ?? randomUUID();
    const branch = `carry/verify/${key}-${nonce}`;
    const endpoint = `actions/workflows/${input.file}`;
    const save = (next: typeof phase.Type) =>
      writeFileAtomic(
        file,
        JSON.stringify({
          commit: input.commit,
          nonce,
          phase: next,
          repo,
          workflow: input.file,
        }),
      );
    const previous = prior?.phase;
    if (previous?.state === "submitted") return { branch, id: previous.id };
    const rejected = (status: number) =>
      cleanup(host, branch).pipe(
        Effect.andThen(
          Effect.fail(
            `Dispatch rejected: HTTP ${String(status)}. ` +
              "Correct the configuration and start a new run.",
          ),
        ),
      );
    if (previous?.state === "rejected") return yield* rejected(previous.status);
    const id = yield* Effect.gen(function* () {
      if (previous?.state === "dispatching")
        return yield* recover(host, endpoint, branch);
      if (previous === undefined) yield* save({ state: "prepared" });
      const ref = host.branch(branch);
      const action = stageDecision(input.commit, yield* ref.read);
      if (action === "refuse")
        return yield* Effect.fail(`Unexpected tip on ${branch}`);
      if (action === "create") yield* ref.create;
      yield* save({ state: "dispatching" });
      const response = yield* host
        .request(`${endpoint}/dispatches`, JSON.stringify({ ref: branch }))
        .pipe(
          Effect.catchIf(
            (error): error is HttpFailureError =>
              error instanceof HttpFailureError &&
              definitiveRejection(error.status),
            (error) =>
              save({ state: "rejected", status: error.status }).pipe(
                Effect.andThen(rejected(error.status)),
              ),
          ),
          Effect.flatMap(Schema.decodeUnknownEffect(dispatch)),
        );
      return response.workflow_run_id;
    });
    yield* save({ id, state: "submitted" });
    return { branch, id };
  }).pipe(exclusive(file));
};

export const githubWorkflow: WorkflowVerifier = (input) =>
  Effect.gen(function* () {
    const repo = yield* Config.String("CARRY_WORKFLOW_REPOSITORY");
    const token = yield* Config.Redacted("CARRY_WORKFLOW_TOKEN");
    const host = {
      branch: yield* sandbox(input, repo, { token }),
      request: api(repo, token),
    };
    const { branch, id } = yield* startWorkflow(input, repo, host);
    const result = yield* observe(repo, token, {
      branch,
      commit: input.commit,
      file: input.file,
      id,
    });
    yield* cleanup(host, branch);
    if (result._tag === "Terminal") return yield* Effect.fail(result.reason);
    return result;
  }).pipe(
    Effect.timeout(`${input.timeoutMinutes} minutes`),
    Effect.mapError((cause) => `Workflow ${input.file}: ${String(cause)}`),
  );
