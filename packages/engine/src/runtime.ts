/*
 * The durable workflow runtime. One process owns one SQLite journal; activity
 * results recorded there are replayed instead of re-executed when a run with
 * the same identity resumes.
 */
import { Layer } from "effect";
import { ClusterWorkflowEngine, SingleRunner } from "effect/cluster";
import { Digest } from "effect/crypto";

import { journalLayer } from "./journal";
import type { RemoteJournal } from "./journal";

export type { RemoteJournal } from "./journal";

/** SingleRunner keeps both message and runner storage in the same database. */
export const workflowRuntime = (
  filename: string,
  remote?: RemoteJournal & { readonly owner: string },
) =>
  ClusterWorkflowEngine.layer.pipe(
    Layer.provide(SingleRunner.layer({ runnerStorage: "sql" })),
    Layer.provide(journalLayer(filename, remote)),
    // Cluster storage derives message identities with a digest.
    Layer.provide(Digest.layerWebCrypto),
  );
