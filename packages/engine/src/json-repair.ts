import type { JsonRepair } from "@carry/domain/json-repair";

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const field = (value: unknown, key: string): unknown =>
  object(value) && Object.hasOwn(value, key) ? value[key] : undefined;

const indentWidths = [0, 2];

/*
 * Require lossless round trips to reject duplicate keys, rounded numbers,
 * alternate escapes and incidental edits to whitespace.
 */
export const permitsJsonRepair = (
  rule: JsonRepair,
  before: string,
  after: string,
): boolean => {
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
    if (rule.kind === "insert") {
      if (
        !Array.isArray(base) ||
        !Array.isArray(candidate) ||
        candidate.length !== base.length + 1
      )
        return false;
      const id = field(rule.entry, rule.key);
      if (
        typeof id !== "string" ||
        base.some((item: unknown) => field(item, rule.key) === id)
      )
        return false;
      const index = candidate.findIndex(
        (item: unknown) => JSON.stringify(item) === JSON.stringify(rule.entry),
      );
      if (index === -1) return false;
      candidate.splice(index, 1);
      return JSON.stringify(candidate) === JSON.stringify(base);
    }
    const key = rule.keys.at(-1);
    if (key === undefined) return false;
    const container = (root: unknown) =>
      rule.keys
        .slice(0, -1)
        .reduce<unknown>((current, name) => field(current, name), root);
    const target = container(candidate);
    const old = field(container(base), key);
    const next = field(target, key);
    if (
      !object(target) ||
      typeof old !== "string" ||
      typeof next !== "string" ||
      old === next ||
      old.length !== next.length ||
      !(/^[a-f0-9]+$/u.test(old) && /^[a-f0-9]+$/u.test(next))
    )
      return false;
    target[key] = old;
    return JSON.stringify(base) === JSON.stringify(candidate);
  } catch {
    return false;
  }
};
