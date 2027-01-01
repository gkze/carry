import type { JsonRepair } from "@carry/domain/json-repair";

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const field = (value: unknown, key: string): unknown =>
  object(value) && Object.hasOwn(value, key) ? value[key] : undefined;

const hex = /^[a-f0-9]+$/u;

const indentWidths = [0, 2];

const replaceAt = (
  value: unknown,
  keys: readonly string[],
  replacement: unknown,
): unknown => {
  const [head, ...rest] = keys;
  if (head === undefined || !object(value) || !Object.hasOwn(value, head))
    return value;
  const updated =
    rest.length === 0 ? replacement : replaceAt(value[head], rest, replacement);
  return Object.fromEntries(
    Object.entries(value).map(([name, entry]) => [
      name,
      name === head ? updated : entry,
    ]),
  );
};

interface RevertState {
  readonly candidate: unknown;
  readonly reverted: boolean;
}

const revertRule = (
  rule: JsonRepair,
  base: unknown,
  state: RevertState,
): RevertState => {
  if (rule.kind === "insert") {
    if (!Array.isArray(base) || !Array.isArray(state.candidate)) return state;
    const id = field(rule.entry, rule.key);
    if (
      typeof id !== "string" ||
      base.some((item: unknown) => field(item, rule.key) === id)
    )
      return state;
    const encoded = JSON.stringify(rule.entry);
    const index = state.candidate.findIndex(
      (item: unknown) => JSON.stringify(item) === encoded,
    );
    if (index === -1) return state;
    return {
      candidate: state.candidate.filter(
        (_item: unknown, position: number) => position !== index,
      ),
      reverted: true,
    };
  }
  const key = rule.keys.at(-1);
  if (key === undefined) return state;
  const container = (root: unknown) =>
    rule.keys
      .slice(0, -1)
      .reduce<unknown>((current, name) => field(current, name), root);
  const old = field(container(base), key);
  const next = field(container(state.candidate), key);
  if (
    typeof old !== "string" ||
    typeof next !== "string" ||
    old === next ||
    old.length !== next.length ||
    !(hex.test(old) && hex.test(next))
  )
    return state;
  return {
    candidate: replaceAt(state.candidate, rule.keys, old),
    reverted: true,
  };
};

/*
 * Require lossless round trips to reject duplicate keys, rounded numbers,
 * alternate escapes and incidental edits to whitespace. Multiple rules for the
 * same path compose so a patch may update more than one constrained field or
 * array entry in one file.
 */
export const permitsJsonRepairs = (
  rules: readonly JsonRepair[],
  before: string,
  after: string,
): boolean => {
  if (rules.length === 0) return false;
  try {
    const base: unknown = JSON.parse(before);
    const candidate: unknown = JSON.parse(after);
    const newline = before.endsWith("\n") ? "\n" : "";
    const indent = indentWidths.find(
      (space) => JSON.stringify(base, undefined, space) + newline === before,
    );
    if (
      indent === undefined ||
      JSON.stringify(candidate, undefined, indent) + newline !== after
    )
      return false;
    const outcome = rules.reduce<RevertState>(
      (state, rule) => revertRule(rule, base, state),
      { candidate, reverted: false },
    );
    return (
      outcome.reverted &&
      JSON.stringify(base) === JSON.stringify(outcome.candidate)
    );
  } catch {
    return false;
  }
};

export const permitsJsonRepair = (
  rule: JsonRepair,
  before: string,
  after: string,
): boolean => permitsJsonRepairs([rule], before, after);
