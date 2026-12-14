/*
 * Commit trailers that tie a commit back to its patch. Carry reads and writes
 * a strict subset of Git's trailer syntax: the message's final paragraph, when
 * every line in it is `Token: value`. Carry writes only that form, and a
 * paragraph that mixes prose with trailers is not a trailer block. That keeps
 * reading exact for every message Carry produced.
 */

/** Names the patch a commit carries. */
export const patchIdTrailer = "Patch-Id";

/** Names the patch commit a stack commit was replayed from. */
export const patchSourceTrailer = "Patch-Source";

export interface Trailer {
  readonly key: string;
  readonly value: string;
}

const trailerLine = /^(?<key>[A-Za-z0-9][A-Za-z0-9-]*): (?<value>\S.*)$/u;

const paragraphs = (message: string) =>
  message
    .replaceAll("\r\n", "\n")
    .replace(/\s+$/u, "")
    .split(/\n[ \t]*\n/u);

const parseLine = (line: string): Trailer | undefined => {
  const match = trailerLine.exec(line);
  if (match?.groups === undefined) return;
  const { key = "", value = "" } = match.groups;
  return { key, value };
};

const parseBlock = (paragraph: string): readonly Trailer[] | undefined => {
  const parsed = paragraph.split("\n").map((line) => parseLine(line));
  return parsed.every((entry): entry is Trailer => entry !== undefined)
    ? parsed
    : undefined;
};

/** The final paragraph's trailers, if it is a trailer block. */
const finalBlock = (blocks: readonly string[]) =>
  blocks.length < 2 ? undefined : parseBlock(blocks.at(-1) ?? "");

/** The message's trailers, in order; none when it has no trailer block. */
export const parseTrailers = (message: string): readonly Trailer[] => {
  const blocks = paragraphs(message);
  return finalBlock(blocks) ?? [];
};

/** Every value of one trailer key, compared case-insensitively. */
export const trailerValues = (message: string, key: string) =>
  parseTrailers(message)
    .filter((entry) => entry.key.toLowerCase() === key.toLowerCase())
    .map(({ value }) => value);

/**
 * Rewrite a message's trailer block: drop every trailer whose key is in
 * `remove` or `set`, then append `set` in order. The body is unchanged.
 */
export const withTrailers = (
  message: string,
  set: readonly Trailer[],
  remove: readonly string[] = [],
) => {
  const blocks = paragraphs(message);
  const existing = finalBlock(blocks);
  const body = existing === undefined ? blocks : blocks.slice(0, -1);
  const dropped = new Set(
    [...remove, ...set.map(({ key }) => key)].map((key) => key.toLowerCase()),
  );
  const kept = (existing ?? []).filter(
    ({ key }) => !dropped.has(key.toLowerCase()),
  );
  const trailers = [...kept, ...set].map(
    ({ key, value }) => `${key}: ${value}`,
  );
  const block = trailers.length === 0 ? [] : [trailers.join("\n")];
  return `${[...body, ...block].join("\n\n")}\n`;
};
