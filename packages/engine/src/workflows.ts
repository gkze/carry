import { Context, Effect } from "effect";
import type { FileSystem } from "effect";

import type { Sha } from "@carry/domain/identifiers";

import type { Verification } from "./verify";

export interface WorkflowRequest {
  readonly commit: Sha;
  readonly file: string;
  readonly forkRemote: string;
  readonly upstreamUrl: string;
  readonly repository: string;
  readonly journal: string;
  readonly timeoutMinutes: number;
}
export type WorkflowVerifier = (
  input: WorkflowRequest,
) => Effect.Effect<Verification, string, FileSystem.FileSystem>;
export const WorkflowChecks = Context.Reference<WorkflowVerifier>(
  "@carry/engine/WorkflowChecks",
  { defaultValue: () => () => Effect.fail("No workflow verifier configured") },
);
