/*
 * Appends to the files that GitHub gives a step: its summary and its outputs.
 */
import { FileSystem } from "effect";

/** A heredoc delimiter that does not occur in the value it encloses. */
export const delimiter = (value: string): string => {
  const candidate = `CARRY_${crypto.randomUUID()}`;
  return value.includes(candidate) ? delimiter(value) : candidate;
};

/** Append text to a step file. */
export const append = (file: string, text: string) =>
  FileSystem.FileSystem.use((fs) =>
    fs.writeFileString(file, text, { flag: "a" }),
  );
