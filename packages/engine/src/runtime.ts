/*
 * The durable workflow runtime. One process owns one SQLite journal; activity
 * results recorded there are replayed instead of re-executed when a run with
 * the same identity resumes.
 */
import * as SqliteClient from "@effect/sql-sqlite-bun/SqliteClient";
import { Layer } from "effect";
import { ClusterWorkflowEngine, SingleRunner } from "effect/cluster";
import { Digest } from "effect/crypto";

/**
 * A single-runner workflow engine journaled to `filename`. Message and runner
 * storage both live in the journal, so a crashed process resumes from it.
 */
export const workflowRuntime = (filename: string) =>
  ClusterWorkflowEngine.layer.pipe(
    Layer.provide(SingleRunner.layer({ runnerStorage: "sql" })),
    Layer.provide(SqliteClient.layer({ filename })),
    // Cluster storage derives message identities with a digest.
    Layer.provide(Digest.layerWebCrypto),
  );
