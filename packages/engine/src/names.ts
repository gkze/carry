import { createHash } from "node:crypto";

import type { RunId } from "@carry/domain/identifiers";

/** Refs a run owns locally; none of them is ever pushed. */
export const runRefPrefix = (run: RunId) => `refs/carry/runs/${run}/`;

/** Hex digits of a digest kept in a worktree name. */
const nameDigits = 12;

/**
 * A run's own worktree for one purpose. The name carries a digest of the run
 * and purpose together, so `r` + `patch-a-stack` and `r-patch-a` + `stack`
 * never share a worktree.
 */
export const worktreeName = (run: string, purpose: string) =>
  `carry-${createHash("sha256")
    .update(JSON.stringify([run, purpose]))
    .digest("hex")
    .slice(0, nameDigits)}`;

const escape = (text: string) =>
  text.replaceAll(/[.+?^${}()|[\]\\]/gu, String.raw`\$&`);

/** Whether `file` matches a rule path, where `*` stays within a component. */
export const matchesPath = (pattern: string, file: string) =>
  new RegExp(`^${escape(pattern).replaceAll("*", "[^/]*")}$`, "u").test(file);
