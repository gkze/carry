/*
 * Promotion publishes a refreshed stack. It trusts nothing the refresh wrote:
 * the manifest is re-checked against the plan and the configuration, every
 * commit it publishes is re-derived from inputs promotion fetches itself (see
 * `derive.ts`), and the remote is re-read before one ref transaction moves
 * every ref.
 *
 * A replaced published tip is kept under `refs/carry/backups/`, named so the
 * newest sort last; backups beyond the configured retention are deleted in the
 * same transaction.
 */
import { Effect } from "effect";

import type { Sha } from "@carry/domain/identifiers";
import { commit as readCommit } from "@carry/git/history";

import { ForkAdvanced } from "./errors";
import { deriveCandidate } from "./promote-derive";
import { asGitFailure, readInputs } from "./promote-inputs";
import type { PromoteInput } from "./promote-inputs";
import {
  backupPrefix,
  backupRef,
  expiredBackups,
  plannedChanges,
} from "./promote-refs";
import { RefTransaction } from "./transaction";
import type { Guarantee, RefChange } from "./transaction";

export type { PromoteInput } from "./promote-inputs";
export { backupPrefix, backupRef, reviewRef } from "./promote-refs";

export type Promotion =
  | { readonly _tag: "AlreadyPromoted"; readonly candidate: Sha }
  | {
      readonly _tag: "Promoted";
      readonly candidate: Sha;
      readonly guarantee: Guarantee;
      readonly refs: readonly RefChange[];
    };

/**
 * Publish `manifest`. The published branch must be where the refresh found it
 * or already at the candidate; refs already at their target are left alone, so
 * a promotion interrupted after some refs moved can be repeated. Promoting a
 * stack whose every ref is in place is a successful no-op.
 */
export const promote = (input: PromoteInput & { readonly state: string }) =>
  Effect.gen(function* () {
    const { config, manifest } = input;
    const { fetched, repository } = yield* readInputs(input);
    const published = `refs/heads/${config.fork.branch}`;
    if (
      fetched.published !== manifest.previous &&
      fetched.published !== manifest.candidate
    )
      return yield* new ForkAdvanced({
        ...(manifest.previous === undefined
          ? {}
          : { expected: manifest.previous }),
        ...(fetched.published === undefined
          ? {}
          : { found: fetched.published }),
      });
    yield* deriveCandidate(repository, input.state, { ...input, fetched });
    const transaction = yield* RefTransaction;
    /* A stack that reproduces the published one replaces nothing. */
    const backup =
      manifest.previous === undefined ||
      manifest.previous === manifest.candidate
        ? undefined
        : backupRef(
            manifest.previous,
            (yield* readCommit(repository, manifest.previous)).committer
              .timestamp,
          );
    const tracked = plannedChanges(input, new Map(), backup).map(
      ({ ref }) => ref,
    );
    const current = yield* transaction.read([...new Set(tracked)]);
    const found = current.get(published);
    if (found !== manifest.previous && found !== manifest.candidate)
      return yield* new ForkAdvanced({
        ...(manifest.previous === undefined
          ? {}
          : { expected: manifest.previous }),
        ...(found === undefined ? {} : { found }),
      });
    const pending = plannedChanges(input, current, backup).filter(
      ({ ref, to }) => current.get(ref) !== to,
    );
    if (pending.length === 0)
      return {
        _tag: "AlreadyPromoted",
        candidate: manifest.candidate,
      } satisfies Promotion;
    const existing = yield* transaction.list(backupPrefix);
    const refs = [
      ...pending,
      ...expiredBackups(existing, backup, config.retention.backups),
    ];
    yield* transaction.apply(refs);
    return {
      _tag: "Promoted",
      candidate: manifest.candidate,
      guarantee: transaction.guarantee,
      refs,
    } satisfies Promotion;
  }).pipe(asGitFailure);
