import { Schema } from "effect";

import { Sha } from "@carry/domain/identifiers";

const fieldCount = 4;
const isSha = Schema.is(Sha);

const parseLine = (line: string) => {
  const fields = line.split(" ");
  const [source, tip, ref, old] = fields;
  if (
    fields.length !== fieldCount ||
    source === undefined ||
    source === "" ||
    ref === undefined ||
    ref === "" ||
    !isSha(tip) ||
    !isSha(old)
  )
    return;
  return { ref, tip };
};

/** Git supplies local ref, local object, destination ref and old object. */
export const pushUpdates = (input: string) => {
  const parsed = input
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => parseLine(line));
  if (parsed.some((entry) => entry === undefined)) return;
  return parsed.filter(
    (entry): entry is { readonly ref: string; readonly tip: Sha } =>
      entry !== undefined &&
      entry.ref.startsWith("refs/heads/") &&
      !/^0+$/u.test(entry.tip),
  );
};
