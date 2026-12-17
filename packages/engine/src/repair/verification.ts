import type { Unrunnable, Verification } from "#src/verify";
import type { CheckPolicy, Patch } from "@carry/domain/config";

export interface ToolScope {
  readonly checks: Patch["verify"];
  readonly workflows?: readonly string[];
  readonly directory: string;
  readonly policy: CheckPolicy;
}

export interface VerificationPlan {
  readonly checks: Patch["verify"];
  readonly workflows: readonly string[];
}
export const verificationPlan = (patch: Patch): VerificationPlan => ({
  checks: patch.verify,
  workflows: [...new Set(patch.workflows?.verify)],
});

export const deltaRejection = (changed: readonly string[]) =>
  changed.length === 0
    ? "the repair made no changes against the base"
    : undefined;

export const checkReport = (
  { checks, workflows }: VerificationPlan,
  result: Verification | Unrunnable,
) => {
  const pendingWorkflows = workflows;
  if (result._tag === "Passed")
    return {
      local: checks.length === 0 ? "not-configured" : "passed",
      output: "",
      pendingWorkflows,
    } as const;
  if (result._tag === "Unrunnable")
    return {
      command: result.command,
      local: "unrunnable",
      output: `cannot run: ${result.reason}`,
      pendingWorkflows,
    } as const;
  return {
    command: result.command,
    exitCode: result.exitCode,
    local: "failed",
    output: result.output,
    pendingWorkflows,
  } as const;
};
