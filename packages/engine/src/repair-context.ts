/*
 * The context a repair agent starts from, gathered from the repository alone.
 * Sources that need a forge or run-history adapter are reported unavailable
 * rather than left out.
 */
import { Effect } from "effect";

import type { Patch } from "@carry/domain/config";
import type { Sha } from "@carry/domain/identifiers";
import type {
  ContextSource,
  RepairFailure,
  RepairRequest,
} from "@carry/domain/repair";
import {
  changedPaths,
  commit as readCommit,
  commitsTouching,
  parent,
  showPatch,
} from "@carry/git/history";
import type { Repository } from "@carry/git/repository";

/** The largest revision diff passed whole; longer diffs are truncated. */
export const diffLimit = 65_536;

/** The most upstream commits listed for the revision's paths. */
export const historyLimit = 50;

/** The most upstream commits inspected while looking for those. */
export const historyScan = 5000;

const unavailable = (note: string): ContextSource => ({
  coverage: "unavailable",
  note,
});

export interface ContextInput {
  readonly base: Sha;
  readonly failure: RepairFailure;
  readonly patch: Patch;
  readonly repository: Repository;
  readonly source: Sha;
  readonly upstream: Sha;
}

/**
 * Gather a repair request from Git alone. Sources that need a forge or run
 * history adapter are reported unavailable rather than left out.
 */
export const gatherContext = (input: ContextInput) =>
  Effect.gen(function* () {
    const { repository, source } = input;
    const { message } = yield* readCommit(repository, source);
    const diff = yield* showPatch(repository, source);
    const own = yield* parent(repository, source);
    const paths = yield* changedPaths(repository, source);
    const history =
      paths.length === 0
        ? { commits: [], complete: true }
        : yield* commitsTouching(repository, {
            from: own,
            limit: historyLimit,
            paths,
            scan: historyScan,
            to: input.upstream,
          });
    const truncated = diff.length > diffLimit;
    const request: RepairRequest = {
      base: input.base,
      failure: input.failure,
      patch: {
        id: input.patch.id,
        sensitive: input.patch.sensitive,
        ...(input.patch.description === undefined
          ? {}
          : { description: input.patch.description }),
      },
      source: {
        commit: source,
        diff: truncated ? diff.slice(0, diffLimit) : diff,
        message,
      },
      sources: {
        intent:
          input.patch.description === undefined
            ? { coverage: "partial", note: "commit message only" }
            : { coverage: "complete" },
        patchDiff: truncated
          ? { coverage: "partial", note: `first ${String(diffLimit)} bytes` }
          : { coverage: "complete" },
        priorRuns: unavailable("no run history adapter is configured"),
        upstreamDiscussions: unavailable("no forge adapter is configured"),
        upstreamHistory: history.complete
          ? { coverage: "complete" }
          : {
              coverage: "partial",
              note: `at most ${String(historyLimit)} of the newest ${String(
                historyScan,
              )} commits`,
            },
      },
      upstream: input.upstream,
      upstreamChanges: history.commits,
      verify: input.patch.verify,
    };
    return request;
  });
