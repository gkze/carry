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
import { commit as readCommit, parent } from "@carry/git/history";
import type { Repository } from "@carry/git/repository";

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
    const commits: LineageCommit[] = [];
    let at = tip;
    while (commits.length < lineageLimit) {
      const { message } = yield* readCommit(repository, at);
      const ids = trailerValues(message, patchIdTrailer);
      const [only] = ids;
      const patch = ids.length === 1 ? decodePatch(only) : Option.none();
      if (Option.isNone(patch)) break;
      const below = yield* parent(repository, at).pipe(Effect.option);
      if (Option.isNone(below)) break;
      const [recorded] = trailerValues(message, patchSourceTrailer);
      const source = decodeSha(recorded);
      commits.push({
        id: at,
        message,
        patch: patch.value,
        ...(Option.isSome(source) ? { source: source.value } : {}),
      });
      at = below.value;
    }
    return { boundary: at, commits } satisfies Lineage;
  });
