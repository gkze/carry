import type { RepairPolicy } from "@carry/domain/config";

import type { Turn } from "./state";

const million = 1_000_000;
const summaryLimit = 2048;

/** Stop before the next paid turn once reported usage hits a limit. */
export const budgetStop = (
  policy: Pick<RepairPolicy, "maxTokens" | "cost">,
  turns: readonly Pick<Turn, "usage">[],
) => {
  const { cost, maxTokens } = policy;
  if (cost === undefined && maxTokens === undefined) return;
  const missingUsage = turns.some(
    ({ usage }) => usage === undefined || usage.input + usage.output === 0,
  );
  if (missingUsage)
    return "the model did not report usage for a budgeted repair";
  const totals = turns.reduce(
    (acc, { usage }) => ({
      input: acc.input + (usage?.input ?? 0),
      output: acc.output + (usage?.output ?? 0),
    }),
    { input: 0, output: 0 },
  );
  if (maxTokens !== undefined && totals.input + totals.output >= maxTokens)
    return "the repair reached its token budget";
  return cost !== undefined &&
    totals.input * cost.inputUsdPerMillion +
      totals.output * cost.outputUsdPerMillion >=
      cost.maxUsd * million
    ? "the repair reached its estimated cost budget"
    : undefined;
};

/** Rebuild resets from whole turns to preserve tool calls and results. */
export const conversation = (
  turns: readonly Pick<Turn, "messages" | "note">[],
  limit?: number,
) => {
  const { start } =
    limit === undefined
      ? { start: 0 }
      : turns.reduce(
          (state, turn, index) => {
            const nextSize = state.size + JSON.stringify(turn.messages).length;
            return nextSize > limit
              ? { size: 0, start: index + 1 }
              : { size: nextSize, start: state.start };
          },
          { size: 0, start: 0 },
        );
  const history = turns.slice(start).flatMap((turn) => turn.messages);
  const notes = turns
    .map((turn) => turn.note)
    .join("\n")
    .slice(-summaryLimit);
  const summary =
    start > 0 && start === turns.length
      ? "Earlier messages were compacted. Inspect the worktree before " +
        `continuing. Recent notes: ${notes}`
      : undefined;
  return { history, summary };
};

/** One extra turn per net resolved file, never double count regressions. */
export const turnLimit = (
  policy: Pick<RepairPolicy, "maxTurns" | "progressTurns">,
  initial: number,
  remaining: readonly number[],
) =>
  policy.maxTurns +
  Math.min(
    policy.progressTurns ?? 0,
    initial - remaining.reduce((best, count) => Math.min(best, count), initial),
  );
