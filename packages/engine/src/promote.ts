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
import type { StackManifest } from "@carry/domain/settlement";
import { commit as readCommit } from "@carry/git/history";

import { asGitFailure, ForkAdvanced, InvalidManifest } from "./errors";
import { deriveCandidate } from "./promote-derive";
import { readInputs } from "./promote-inputs";
import type { PromoteInput } from "./promote-inputs";
import {
  backupPrefix,
  backupRef,
  expiredBackups,
  plannedChanges,
  trackedRefs,
} from "./promote-refs";
import { headRef } from "./run";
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

const checkPublished = (
  manifest: Pick<StackManifest, "candidate" | "previous">,
  found: Sha | undefined,
) =>
  found === manifest.previous || found === manifest.candidate
    ? Effect.void
    : Effect.fail(
        new ForkAdvanced({
          ...(manifest.previous === undefined
            ? {}
            : { expected: manifest.previous }),
          ...(found === undefined ? {} : { found }),
        }),
      );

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
    const published = headRef(config.fork.branch);
    yield* checkPublished(manifest, fetched.published);
    const transaction = yield* RefTransaction;
    const existing = yield* transaction.list(backupPrefix);
    if (
      transaction.guarantee === "atomic" &&
      fetched.published === manifest.candidate &&
      manifest.previous !== undefined &&
      manifest.previous !== manifest.candidate &&
      ![...existing.values()].includes(manifest.previous)
    )
      return yield* new InvalidManifest({
        reason:
          `previous tip ${manifest.previous} is not verified ` +
          "by the remote",
      });
    yield* deriveCandidate(repository, input.state, { ...input, fetched });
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
    const current = yield* transaction.read(trackedRefs(input, backup));
    yield* checkPublished(manifest, current.get(published));
    const pending = plannedChanges(input, current, backup);
    if (pending.length === 0)
      return {
        _tag: "AlreadyPromoted",
        candidate: manifest.candidate,
      } satisfies Promotion;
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
