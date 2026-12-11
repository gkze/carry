/*
 * How promotion moves remote refs. A forge adapter that can update several
 * refs atomically, each leased on its expected value, reports `atomic`. The
 * direct adapter re-reads the remote and then pushes, so it reports `checked`:
 * a concurrent update between the read and the push is not detected, and a
 * partially rejected push can move some refs and not others. Repeating the
 * promotion finishes such a partial update, because refs already at their
 * target are left alone.
 */
import { Context, Effect } from "effect";

import type { Sha } from "@carry/domain/identifiers";
import { fetchPattern, fetchRef, push } from "@carry/git/refs";
import { open } from "@carry/git/repository";
import type { Credential, GitError, Repository } from "@carry/git/repository";

import { PromotionRejected } from "./errors";
import type { ForgeError } from "./errors";

export interface RefChange {
  /** The value the ref must have now; absent requires that it not exist. */
  readonly expected?: Sha;
  readonly ref: string;
  /** The ref's new value; absent deletes it. */
  readonly to?: Sha;
}

export type Guarantee = "atomic" | "checked";

export class RefTransaction extends Context.Service<
  RefTransaction,
  {
    /** Apply every change, or none when an expectation does not hold. */
    readonly apply: (
      changes: readonly RefChange[],
    ) => Effect.Effect<void, ForgeError | GitError | PromotionRejected>;
    readonly guarantee: Guarantee;
    /** Every remote ref under `prefix` and its value. */
    readonly list: (
      prefix: string,
    ) => Effect.Effect<ReadonlyMap<string, Sha>, ForgeError | GitError>;
    /** The remote's current value of each ref; absent refs are omitted. */
    readonly read: (
      refs: readonly string[],
    ) => Effect.Effect<ReadonlyMap<string, Sha>, ForgeError | GitError>;
  }
>()("@carry/engine/RefTransaction") {}

export interface DirectOptions {
  readonly credential?: Credential;
  readonly remote: string;
  readonly repository: string;
  /** Names the local refs that hold what was read from the remote. */
  readonly scratch: string;
}

/** Re-read, check, then push: for remotes with no transactional API. */
export const direct = (options: DirectOptions) => {
  const credential =
    options.credential === undefined ? {} : { credential: options.credential };
  const readFrom = (repository: Repository, refs: readonly string[]) =>
    Effect.gen(function* () {
      const values = new Map<string, Sha>();
      for (const [index, ref] of refs.entries()) {
        const value = yield* fetchRef(repository, {
          ...credential,
          into: `${options.scratch}/read/${String(index)}`,
          ref,
          remote: options.remote,
        });
        if (value !== undefined) values.set(ref, value);
      }
      return values;
    });
  const read = (refs: readonly string[]) =>
    open(options.repository).pipe(
      Effect.flatMap((repository) => readFrom(repository, refs)),
    );
  return RefTransaction.of({
    apply: (changes) =>
      Effect.gen(function* () {
        if (changes.length === 0) return;
        const repository = yield* open(options.repository);
        const current = yield* readFrom(
          repository,
          changes.map(({ ref }) => ref),
        );
        const stale = changes.filter(
          ({ expected, ref }) => current.get(ref) !== expected,
        );
        if (stale.length > 0)
          return yield* new PromotionRejected({
            reason: `moved since the refresh: ${stale
              .map(({ ref }) => ref)
              .join(", ")}`,
          });
        yield* push(repository, {
          ...credential,
          remote: options.remote,
          updates: changes,
        });
      }),
    guarantee: "checked",
    list: (prefix) =>
      open(options.repository).pipe(
        Effect.flatMap((repository) =>
          fetchPattern(repository, {
            ...credential,
            into: `${options.scratch}/list/`,
            prefix,
            remote: options.remote,
          }),
        ),
      ),
    read,
  });
};
