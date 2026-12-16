/*
 * The tools a repair agent edits a patch's worktree with. Every path is
 * resolved inside the worktree and refused if it leaves it or names `.git` in
 * any letter case at any depth. Reads may follow a symbolic link only to a
 * file inside the worktree; writes never go through one, and the final open
 * refuses a link that appears in between. Tool failures are returned to the
 * model as results, never thrown into the workflow.
 *
 * The run_checks tool runs repository code under the configured check
 * policy, including its optional sandbox (see verify.ts).
 */
import fs from "node:fs/promises";
import path from "node:path";

import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { ChildProcessSpawner } from "effect/process";

import { verifyOrUnrunnable } from "#src/verify";
import type { CheckPolicy, Command } from "@carry/domain/config";
import { confine, isGitName, problem, writeNoFollow } from "@carry/git/confine";

import { searchWorktree } from "./search/fs";
import { searchMatchLimit } from "./search/types";

/** The largest file the agent reads whole. */
export const readLimit = 262_144;

/** The most directory entries listed at once. */
export const listLimit = 500;

const RelativePath = Schema.String.annotate({
  description: "A path relative to the repository root, using `/`.",
});

const Problem = Schema.Struct({ problem: Schema.String });

const ReadFile = Tool.make("read_file", {
  description: "Read a text file from the worktree.",
  failure: Problem,
  failureMode: "return",
  parameters: Schema.Struct({ path: RelativePath }),
  success: Schema.Struct({ content: Schema.String, truncated: Schema.Boolean }),
});

const ListFiles = Tool.make("list_files", {
  description: "List the entries of a directory in the worktree.",
  failure: Problem,
  failureMode: "return",
  parameters: Schema.Struct({ directory: RelativePath }),
  success: Schema.Struct({ entries: Schema.Array(Schema.String) }),
});

const SearchMatch = Schema.Struct({
  column: Schema.Int,
  line: Schema.Int,
  path: Schema.String,
  text: Schema.String,
});

const TruncatedReason = Schema.Literals([
  "max_bytes",
  "max_depth",
  "max_entries",
  "max_files",
  "max_results",
]);

const SearchText = Tool.make("search_text", {
  description:
    "Search for literal single-line text in files inside the worktree. " +
    "Optionally scope to a relative file or directory path; results are " +
    "deterministic and bounded.",
  failure: Problem,
  failureMode: "return",
  parameters: Schema.Struct({
    caseSensitive: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Match letter case exactly. Defaults to true.",
      }),
    ),
    maxResults: Schema.optionalKey(
      Schema.Int.annotate({
        description: `Maximum matching lines to return, capped at ${String(
          searchMatchLimit,
        )}.`,
      }),
    ),
    path: Schema.optionalKey(RelativePath),
    query: Schema.String.annotate({
      description: "Non-empty single-line literal text to find.",
    }),
  }),
  success: Schema.Struct({
    filesSearched: Schema.Int,
    matches: Schema.Array(SearchMatch),
    skippedBinary: Schema.Int,
    skippedLarge: Schema.Int,
    truncated: Schema.Boolean,
    truncatedReason: Schema.optionalKey(TruncatedReason),
  }),
});

const WriteFile = Tool.make("write_file", {
  description: "Replace a file's whole content, creating it if needed.",
  failure: Problem,
  failureMode: "return",
  parameters: Schema.Struct({ content: Schema.String, path: RelativePath }),
  success: Schema.Struct({ written: Schema.Int }),
});

const ReplaceInFile = Tool.make("replace_in_file", {
  description:
    "Replace one exact occurrence of `search` with `replace`. Fails unless " +
    "`search` occurs exactly once.",
  failure: Problem,
  failureMode: "return",
  parameters: Schema.Struct({
    path: RelativePath,
    replace: Schema.String,
    search: Schema.String,
  }),
  success: Schema.Struct({ replaced: Schema.Boolean }),
});

const RunChecks = Tool.make("run_checks", {
  description: "Run the patch's checks in the worktree. Call it before finish.",
  success: Schema.Struct({
    command: Schema.optionalKey(Schema.Array(Schema.String)),
    exitCode: Schema.optionalKey(Schema.Int),
    output: Schema.String,
    passed: Schema.Boolean,
  }),
});

const Decline = Tool.make("decline", {
  description:
    "Give up on this patch, with the reason. Carry then ships its last " +
    "published revision or leaves it out.",
  parameters: Schema.Struct({ reason: Schema.String }),
  success: Schema.Struct({ declined: Schema.Boolean }),
});

const Finish = Tool.make("finish", {
  description:
    "End the repair: the patch is repaired and its checks pass. Give a short " +
    "summary of what you changed and why.",
  parameters: Schema.Struct({ summary: Schema.String }),
  success: Schema.Struct({ finished: Schema.Boolean }),
});

export const RepairToolkit = Toolkit.make(
  ReadFile,
  ListFiles,
  SearchText,
  WriteFile,
  ReplaceInFile,
  RunChecks,
  Finish,
  Decline,
);

/** The tool name that ends a repair as declined. */
export const declineTool = Decline.name;

/** The tool name that ends a repair as finished. */
export const finishTool = Finish.name;

const io = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    catch: (cause) =>
      problem(cause instanceof Error ? cause.message : String(cause)),
    try: run,
  });

const readIntoBuffer = async (
  handle: fs.FileHandle,
  buffer: Buffer,
  offset: number,
): Promise<number> => {
  if (offset >= buffer.length) return offset;
  const { bytesRead } = await handle.read(
    buffer,
    offset,
    buffer.length - offset,
    offset,
  );
  return bytesRead === 0
    ? offset
    : readIntoBuffer(handle, buffer, offset + bytesRead);
};

const readBounded = async (target: string, limit: number) => {
  const handle = await fs.open(target, "r");
  try {
    const buffer = Buffer.allocUnsafe(limit + 1);
    const offset = await readIntoBuffer(handle, buffer, 0);
    const truncated = offset > limit;
    const content = new TextDecoder().decode(
      buffer.subarray(0, truncated ? limit : offset),
      { stream: truncated },
    );
    return { content, truncated };
  } finally {
    await handle.close();
  }
};

export interface ToolScope {
  /** The patch's checks, run by `run_checks`. */
  readonly checks: readonly Command[];
  readonly directory: string;
  /** How checks run: their environment and time limit. */
  readonly policy: CheckPolicy;
}

/**
 * Handlers bound to one worktree. The process spawner is captured when the
 * layer is built, because tool handlers may not leave requirements open.
 */
export const repairHandlers = ({ checks, directory, policy }: ToolScope) =>
  RepairToolkit.toLayer(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      return {
        decline: () => Effect.succeed({ declined: true }),
        finish: () => Effect.succeed({ finished: true }),
        list_files: ({ directory: requested }) =>
          confine(directory, requested, "read").pipe(
            Effect.flatMap((target) => io(() => fs.readdir(target))),
            Effect.map((names) => ({
              entries: names
                .filter((name) => !isGitName(name))
                .toSorted()
                .slice(0, listLimit),
            })),
          ),
        read_file: ({ path: requested }) =>
          confine(directory, requested, "read").pipe(
            Effect.flatMap((target) =>
              io(() => readBounded(target, readLimit)),
            ),
          ),
        replace_in_file: ({ path: requested, replace, search }) =>
          Effect.gen(function* () {
            const target = yield* confine(directory, requested, "write");
            const content = yield* io(() => fs.readFile(target, "utf8"));
            const first = content.indexOf(search);
            if (search === "" || first === -1)
              return yield* Effect.fail(problem("`search` does not occur"));
            if (content.includes(search, first + search.length))
              return yield* Effect.fail(
                problem("`search` occurs more than once"),
              );
            yield* io(() =>
              writeNoFollow(
                target,
                content.slice(0, first) +
                  replace +
                  content.slice(first + search.length),
              ),
            );
            return { replaced: true };
          }),
        run_checks: () =>
          verifyOrUnrunnable(policy, directory, checks).pipe(
            Effect.provideService(
              ChildProcessSpawner.ChildProcessSpawner,
              spawner,
            ),
            Effect.map((checked) => {
              if (checked._tag === "Passed")
                return { output: "", passed: true };
              if (checked._tag === "Unrunnable")
                return {
                  command: checked.command,
                  output: `cannot run: ${checked.reason}`,
                  passed: false,
                };
              return {
                command: checked.command,
                exitCode: checked.exitCode,
                output: checked.output,
                passed: false,
              };
            }),
          ),
        search_text: (params) => searchWorktree(directory, params),
        write_file: ({ content, path: requested }) =>
          Effect.gen(function* () {
            const target = yield* confine(directory, requested, "write");
            yield* io(() =>
              fs.mkdir(path.dirname(target), { recursive: true }),
            );
            yield* io(() => writeNoFollow(target, content));
            return { written: content.length };
          }),
      };
    }),
  );
