/*
 * A branch's patch lineage: the commits on top of it that each carry exactly
 * one `Patch-Id` trailer, newest first, and the first commit below them that
 * does not (its boundary). Patch and stack branches are read this way rather
 * than by reachability from upstream, so a rewritten upstream history does not
 * make every old upstream commit look like part of a patch.
 */
import { Effect, Option, Schema } from "effect";

import { PatchId, Sha } from "@carry/domain/identifiers";
import {
  patchIdTrailer,
  patchSourceTrailer,
  trailerValues,
} from "@carry/domain/trailers";
import { commit as readCommit, singleParent } from "@carry/git/history";
import { GitError } from "@carry/git/repository";
import type { Repository } from "@carry/git/repository";

import { stripCommitMessage } from "./replay";

export interface LineageCommit {
  readonly id: Sha;
  readonly message: string;
  readonly patch: PatchId;
  /** The `Patch-Source` trailer, on stack commits. */
  readonly source?: Sha;
}

export interface Lineage {
  /** The first commit below the patches, or a merge or root that ends them. */
  readonly boundary: Sha;
  /** The patch commits, newest first. */
  readonly commits: readonly LineageCommit[];
}

/** The most patch commits one branch may stack. */
const lineageLimit = 10_000;

const decodePatch = Schema.decodeUnknownOption(PatchId);
const decodeSha = Schema.decodeUnknownOption(Sha);

/** The patch commits on top of `tip`, newest first, and their boundary. */
export const lineage = (repository: Repository, tip: Sha) =>
  Effect.gen(function* () {
    /* Skip a trailing deterministic strip commit to read the stack beneath. */
    const head = yield* readCommit(repository, tip);
    const start =
      head.message === stripCommitMessage
        ? yield* singleParent(repository, tip).pipe(
            Effect.map((below) => (below._tag === "Parent" ? below.sha : tip)),
          )
        : tip;
    const walk = (
      at: Sha,
      commits: readonly LineageCommit[],
    ): Effect.Effect<Lineage, GitError> =>
      commits.length >= lineageLimit
        ? Effect.fail(
            new GitError({
              operation: `walk patch lineage from ${tip}`,
              reason:
                `exceeded ${String(lineageLimit)} patch commits without ` +
                "reaching a boundary",
            }),
          )
        : Effect.gen(function* () {
            const { message } = yield* readCommit(repository, at);
            const ids = trailerValues(message, patchIdTrailer);
            const [only] = ids;
            const patch = ids.length === 1 ? decodePatch(only) : Option.none();
            if (Option.isNone(patch)) return { boundary: at, commits };
            const below = yield* singleParent(repository, at);
            if (below._tag !== "Parent") return { boundary: at, commits };
            const [recorded] = trailerValues(message, patchSourceTrailer);
            const source = decodeSha(recorded);
            return yield* walk(below.sha, [
              ...commits,
              {
                id: at,
                message,
                patch: patch.value,
                ...(Option.isSome(source) ? { source: source.value } : {}),
              },
            ]);
          });
    return yield* walk(start, []);
  });

/**
 * The published stack's commit for a patch and the patch commit it was replayed
 * from. Only the stack's own commits are read, however upstream's history
 * changed underneath it.
 */
export const publishedRevision = (
  repository: Repository,
  previous: Sha,
  patch: PatchId,
) =>
  lineage(repository, previous).pipe(
    Effect.map(({ commits }) => {
      const carried = commits.find((entry) => entry.patch === patch);
      return carried === undefined
        ? undefined
        : { commit: carried.id, source: carried.source ?? carried.id };
    }),
  );
