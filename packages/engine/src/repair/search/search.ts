/*
 * Pure deterministic text search over an abstract worktree tree. Ordering,
 * matching, binary detection, line windowing, and traversal limits live here so
 * unit tests verify them without touching the filesystem.
 */
import { Effect } from "effect";

import { defaultSearchLimits } from "./types";
import type {
  SearchEntry,
  SearchLimits,
  SearchMatch,
  SearchOptions,
  SearchResult,
  SearchTree,
  TruncatedReason,
} from "./types";

const decoder = new TextDecoder("utf-8");

const compareCodeUnits = (left: string, right: string) => {
  if (left < right) return -1;
  return left > right ? 1 : 0;
};

const isGitComponent = (name: string) => name.toLowerCase() === ".git";

const joinPosix = (parent: string, name: string) =>
  parent === "" ? name : `${parent}/${name}`;

const snippetFor = (
  line: string,
  span: { readonly length: number; readonly start: number },
  maxLength: number,
) => {
  if (line.length <= maxLength) return line;
  if (span.start + span.length <= maxLength) return line.slice(0, maxLength);
  const visible = Math.min(span.length, maxLength);
  const lead = Math.floor((maxLength - visible) / 2);
  const start = Math.max(
    0,
    Math.min(span.start - lead, line.length - maxLength),
  );
  return line.slice(start, start + maxLength);
};

interface SearchQuery {
  readonly caseSensitive: boolean;
  readonly needle: string;
  readonly rawLength: number;
}

const validateOptions = (options: SearchOptions, limits: SearchLimits) => {
  if (options.query === "")
    return Effect.fail({ problem: "`query` must not be empty" });
  if (options.query.includes("\n") || options.query.includes("\r"))
    return Effect.fail({ problem: "`query` must be a single line" });
  if (options.query.length > limits.maxQueryLength)
    return Effect.fail({
      problem: `\`query\` exceeds ${String(limits.maxQueryLength)} characters`,
    });
  if (
    options.maxResults !== undefined &&
    (!Number.isInteger(options.maxResults) || options.maxResults < 1)
  )
    return Effect.fail({ problem: "`maxResults` must be a positive integer" });
  const caseSensitive = options.caseSensitive ?? true;
  const maxMatches =
    options.maxResults === undefined
      ? limits.maxMatches
      : Math.min(options.maxResults, limits.maxMatches);
  return Effect.succeed({
    maxMatches,
    query: {
      caseSensitive,
      needle: caseSensitive ? options.query : options.query.toLowerCase(),
      rawLength: options.query.length,
    } satisfies SearchQuery,
  });
};

interface ScanState {
  depthTruncated: boolean;
  entriesVisited: number;
  filesSearched: number;
  readonly limits: SearchLimits;
  readonly matches: SearchMatch[];
  readonly maxMatches: number;
  readonly query: SearchQuery;
  skippedBinary: number;
  skippedLarge: number;
  stopReason?: TruncatedReason;
  totalBytes: number;
}

const scanText = (relativePath: string, content: string, state: ScanState) => {
  const { limits, maxMatches, query } = state;
  const matched = content.split("\n").flatMap((rawLine, index) => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const haystack = query.caseSensitive ? line : line.toLowerCase();
    const found = haystack.indexOf(query.needle);
    if (found === -1) return [];
    const column = Math.min(found + 1, Math.max(1, line.length));
    return [
      {
        column,
        line: index + 1,
        path: relativePath,
        text: snippetFor(
          line,
          { length: query.rawLength, start: found },
          limits.maxLineLength,
        ),
      },
    ];
  });
  const remaining = Math.max(0, maxMatches - state.matches.length);
  state.matches.push(...matched.slice(0, remaining));
  if (matched.length > remaining) state.stopReason = "max_results";
};

const scanFile = (
  tree: SearchTree,
  target: { readonly entry: SearchEntry; readonly path: string },
  state: ScanState,
) =>
  Effect.gen(function* () {
    const { limits } = state;
    if (state.filesSearched >= limits.maxFiles) {
      state.stopReason = "max_files";
      return;
    }
    if (
      target.entry.size !== undefined &&
      target.entry.size > limits.maxFileBytes
    ) {
      state.skippedLarge += 1;
      return;
    }
    if (
      target.entry.size !== undefined &&
      state.totalBytes + target.entry.size > limits.maxTotalBytes
    ) {
      state.stopReason = "max_bytes";
      return;
    }
    const bytes = yield* tree.readBytes(target.path, limits.maxFileBytes);
    if (bytes.length > limits.maxFileBytes) {
      state.skippedLarge += 1;
      return;
    }
    if (state.totalBytes + bytes.length > limits.maxTotalBytes) {
      state.stopReason = "max_bytes";
      return;
    }
    state.totalBytes += bytes.length;
    if (bytes.includes(0)) {
      state.skippedBinary += 1;
      return;
    }
    state.filesSearched += 1;
    scanText(target.path, decoder.decode(bytes), state);
  });

interface WalkFrame {
  readonly depth: number;
  readonly entries: readonly string[];
  index: number;
  readonly parent: string;
}

const listSorted = (tree: SearchTree, directory: string) =>
  tree
    .list(directory)
    .pipe(
      Effect.map((names) =>
        names
          .filter((name) => !isGitComponent(name))
          .toSorted(compareCodeUnits),
      ),
    );

const visitEntry = (
  tree: SearchTree,
  step: {
    readonly depth: number;
    readonly path: string;
    readonly stack: WalkFrame[];
  },
  state: ScanState,
) =>
  Effect.gen(function* () {
    const entry = yield* tree.inspect(step.path, false);
    if (entry.kind === "file") {
      yield* scanFile(tree, { entry, path: step.path }, state);
      return;
    }
    if (entry.kind === "directory") {
      if (step.depth >= state.limits.maxDepth) {
        state.depthTruncated = true;
        return;
      }
      step.stack.push({
        depth: step.depth + 1,
        entries: yield* listSorted(tree, step.path),
        index: 0,
        parent: step.path,
      });
    }
  });

const buildResult = (state: ScanState): SearchResult => {
  const truncatedReason =
    state.stopReason ?? (state.depthTruncated ? "max_depth" : undefined);
  return {
    filesSearched: state.filesSearched,
    matches: state.matches,
    skippedBinary: state.skippedBinary,
    skippedLarge: state.skippedLarge,
    truncated: truncatedReason !== undefined,
    ...(truncatedReason === undefined ? {} : { truncatedReason }),
  };
};

/** Search text deterministically inside a scope with explicit bounds. */
export const searchText = (tree: SearchTree, options: SearchOptions) =>
  Effect.gen(function* () {
    const limits = options.limits ?? defaultSearchLimits;
    const { maxMatches, query } = yield* validateOptions(options, limits);
    const label = options.scope === "" ? "." : options.scope;
    const rootEntry = yield* tree.inspect(options.scope, true);
    if (rootEntry.kind === "missing")
      return yield* Effect.fail({ problem: `${label} does not exist` });
    if (rootEntry.kind === "skip")
      return yield* Effect.fail({
        problem: `${label} is not a searchable file or directory`,
      });
    const state: ScanState = {
      depthTruncated: false,
      entriesVisited: 0,
      filesSearched: 0,
      limits,
      matches: [],
      maxMatches,
      query,
      skippedBinary: 0,
      skippedLarge: 0,
      totalBytes: 0,
    };
    if (rootEntry.kind === "file") {
      yield* scanFile(tree, { entry: rootEntry, path: options.scope }, state);
      return buildResult(state);
    }
    const stack: WalkFrame[] = [
      {
        depth: 0,
        entries: yield* listSorted(tree, options.scope),
        index: 0,
        parent: options.scope,
      },
    ];
    const walk = (): Effect.Effect<
      void,
      Effect.Error<ReturnType<typeof visitEntry>>
    > =>
      stack.length === 0 || state.stopReason !== undefined
        ? Effect.void
        : Effect.gen(function* () {
            const frame = stack.at(-1);
            if (frame === undefined || frame.index >= frame.entries.length) {
              stack.pop();
            } else if (state.entriesVisited >= limits.maxEntries) {
              state.stopReason = "max_entries";
            } else {
              const name = frame.entries[frame.index];
              frame.index += 1;
              if (name !== undefined) {
                state.entriesVisited += 1;
                yield* visitEntry(
                  tree,
                  {
                    depth: frame.depth,
                    path: joinPosix(frame.parent, name),
                    stack,
                  },
                  state,
                );
              }
            }
            return yield* walk();
          });
    yield* walk();
    return buildResult(state);
  });
