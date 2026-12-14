/*
 * Types and default bounds for deterministic repair text search.
 */
import type { Effect } from "effect";

/** Maximum matching lines returned by default and ceiling for `maxResults`. */
export const searchMatchLimit = 100;

/** Maximum text files scanned in one search call. */
export const searchFileLimit = 1000;

/** Maximum directory entries inspected in one search call. */
export const searchEntryLimit = 10_000;

/** Maximum size in bytes of a single file scanned by search. */
export const searchFileByteLimit = 262_144;

/** Maximum total bytes read across all files in one search call. */
export const searchTotalByteLimit = 8_388_608;

/** Maximum characters included in each match's `text` snippet. */
export const searchLineLimit = 300;

/** Maximum directory depth descended below the requested scope. */
export const searchDepthLimit = 64;

/** Maximum query length in characters. */
export const searchQueryLimit = 500;

export interface SearchProblem {
  readonly problem: string;
}

export type TruncatedReason =
  | "max_bytes"
  | "max_depth"
  | "max_entries"
  | "max_files"
  | "max_results";

export interface SearchMatch {
  readonly column: number;
  readonly line: number;
  readonly path: string;
  readonly text: string;
}

export interface SearchResult {
  readonly filesSearched: number;
  readonly matches: readonly SearchMatch[];
  readonly skippedBinary: number;
  readonly skippedLarge: number;
  readonly truncated: boolean;
  readonly truncatedReason?: TruncatedReason;
}

export interface SearchLimits {
  readonly maxDepth: number;
  readonly maxEntries: number;
  readonly maxFileBytes: number;
  readonly maxFiles: number;
  readonly maxLineLength: number;
  readonly maxMatches: number;
  readonly maxQueryLength: number;
  readonly maxTotalBytes: number;
}

export const defaultSearchLimits: SearchLimits = {
  maxDepth: searchDepthLimit,
  maxEntries: searchEntryLimit,
  maxFileBytes: searchFileByteLimit,
  maxFiles: searchFileLimit,
  maxLineLength: searchLineLimit,
  maxMatches: searchMatchLimit,
  maxQueryLength: searchQueryLimit,
  maxTotalBytes: searchTotalByteLimit,
};

export interface SearchEntry {
  readonly kind: "directory" | "file" | "missing" | "skip";
  readonly size?: number;
}

export interface SearchTree {
  readonly inspect: (
    relativePath: string,
    allowDirectorySymlink?: boolean,
  ) => Effect.Effect<SearchEntry, SearchProblem>;
  readonly list: (
    relativePath: string,
  ) => Effect.Effect<readonly string[], SearchProblem>;
  readonly readBytes: (
    relativePath: string,
    maxBytes: number,
  ) => Effect.Effect<Uint8Array, SearchProblem>;
}

export interface SearchOptions {
  readonly caseSensitive?: boolean;
  readonly limits?: SearchLimits;
  readonly maxResults?: number;
  readonly query: string;
  readonly scope: string;
}
