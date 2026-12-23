import { Schema } from "effect";

import { Sha } from "@carry/domain/identifiers";

const fieldCount = 4;
const isSha = Schema.is(Sha);

/** Git supplies local ref, local object, destination ref and old object. */
export const pushUpdates = (input: string) => {
  const updates: { ref: string; tip: Sha }[] = [];
  for (const line of input.split(/\r?\n/u).filter(Boolean)) {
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
    if (ref.startsWith("refs/heads/") && !/^0+$/u.test(tip))
      updates.push({ ref, tip });
  }
  return updates;
};
