/*
 * Moving a refreshed stack's objects between machines. Refresh can run in a
 * job without write access to the fork, and promotion in a fresh checkout of
 * another job, so refresh writes a small bare repository holding every commit
 * its manifest names. Promotion fetches from it like any remote, and trusts
 * nothing in it: every object is re-derived before a ref moves.
 */
import path from "node:path";

import { Effect } from "effect";

import type { StackManifest } from "@carry/domain/settlement";
import { fetchPattern, push } from "@carry/git/refs";
import { initBare, open } from "@carry/git/repository";
import type { Repository } from "@carry/git/repository";

import { manifestCommits } from "./derive/derive";
import { runDirectory } from "./report";

/** Where commits are named inside a transfer repository. */
const transferPrefix = "refs/carry/transfer/";

/** The transfer repository a run writes beside its manifest. */
export const transferPath = (state: string, manifest: StackManifest) =>
  path.join(runDirectory(state, manifest.run), "transfer.git");

/** Write every commit `manifest` names into a bare repository at `target`. */
export const writeTransfer = (
  repository: string,
  target: string,
  manifest: StackManifest,
) =>
  Effect.gen(function* () {
    yield* initBare(target);
    yield* push(yield* open(repository), {
      remote: target,
      updates: manifestCommits(manifest).map((commit) => ({
        ref: `${transferPrefix}${commit}`,
        to: commit,
      })),
    });
    return target;
  });

/** Fetch a transfer repository's objects into `repository`. */
export const readTransfer = (repository: Repository, source: string) =>
  fetchPattern(repository, {
    into: "refs/carry/promote/transfer/",
    prefix: transferPrefix,
    remote: path.resolve(source),
  });
