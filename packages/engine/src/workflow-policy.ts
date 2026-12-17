export interface WorkflowTarget {
  readonly commit: string;
  readonly branch: string;
  readonly file: string;
}
interface Observation {
  readonly head_sha: string;
  readonly head_branch: string | null;
  readonly path: string;
  readonly event: string;
  readonly status: string;
  readonly conclusion: string | null;
}
export const workflowOutcome = (target: WorkflowTarget, run: Observation) => {
  if (
    run.head_sha !== target.commit ||
    run.head_branch !== target.branch ||
    run.path !== `.github/workflows/${target.file}` ||
    run.event !== "workflow_dispatch"
  )
    return "stop";
  if (run.status !== "completed") return "wait";
  if (run.conclusion === "success") return "pass";
  return run.conclusion === "failure" ? "fail" : "terminal";
};
