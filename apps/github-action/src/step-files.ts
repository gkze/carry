/*
 * Appends to the files that GitHub gives a step: its summary and its outputs.
 */
import { FileSystem } from "effect";

/** A heredoc delimiter that does not occur in the value it encloses. */
export const delimiter = (value: string) => {
  let candidate = `CARRY_${crypto.randomUUID()}`;
  while (value.includes(candidate)) candidate = `CARRY_${crypto.randomUUID()}`;
  return candidate;
};

/** Append text to a step file. */
export const append = (file: string, text: string) =>
  FileSystem.FileSystem.use((fs) =>
    fs.writeFileString(file, text, { flag: "a" }),
  );
