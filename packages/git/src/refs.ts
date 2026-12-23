/* Reading, writing, fetching, and pushing refs. */
import type * as Es from "@gkze/carry-es-git";
import { Effect } from "effect";

import type { Sha } from "@carry/domain/identifiers";

import {
  attempt,
  attemptAsync,
  GitError,
  toSha,
  withRemote,
} from "./repository";
import type { Repository } from "./repository";

/** Only a missing lookup is recoverable. */
const lookup = (repository: Repository, ref: string) =>
  attempt(`read ${ref}`, () => repository.getReference(ref)).pipe(
    Effect.catchIf(
      (error) => error.gitCode === "NotFound",
      () => Effect.undefined,
    ),
  );

export const target = (repository: Repository, ref: string) =>
  lookup(repository, ref).pipe(
    Effect.flatMap((found) =>
      found === undefined
        ? Effect.undefined
        : attempt(`resolve ${ref}`, () => found.resolve().target()).pipe(
            Effect.flatMap((id) => toSha(`read ${ref}`, id)),
          ),
    ),
  );

export const deleteRef = (repository: Repository, ref: string) =>
  lookup(repository, ref).pipe(
    Effect.flatMap((found) => attempt(`delete ${ref}`, () => found?.delete())),
  );

export const setRef = (repository: Repository, ref: string, commit: Sha) =>
  attempt(`set ${ref}`, () => {
    repository.setDirectRef(ref, commit);
  });

/** Let libgit2 choose the common ref store, including packed and loose refs. */
export const listRefs = (repository: Repository, prefix: string) =>
  prefix.startsWith("refs/")
    ? attempt(`list ${prefix}`, () => repository.directRefs(prefix)).pipe(
        Effect.flatMap((entries) =>
          Effect.forEach(entries, ({ name, oid }) =>
            toSha(`list ${prefix}`, oid).pipe(
              Effect.map((sha) => [name, sha] as const),
            ),
          ),
        ),
        Effect.map((entries) => new Map(entries)),
      )
    : Effect.fail(
        new GitError({
          operation: `list ${prefix}`,
          reason: `ref prefix must start with refs/: ${prefix}`,
        }),
      );

export interface FetchRef {
  readonly credential?: Es.Credential;
  /** A Carry-owned local ref, replaced by the fetch. */
  readonly into: string;
  readonly ref: string;
  /** A configured remote name, a URL, or a path. */
  readonly remote: string;
}

export interface FetchRefTarget {
  /** A Carry-owned local ref, replaced by the fetch. */
  readonly into: string;
  readonly ref: string;
}

export interface FetchRefs {
  readonly credential?: Es.Credential;
  readonly refs: readonly FetchRefTarget[];
  /** A configured remote name, a URL, or a path. */
  readonly remote: string;
}

const fetchOptions = (credential?: Es.Credential): Es.FetchOptions => ({
  downloadTags: "None",
  ...(credential === undefined ? {} : { credential }),
});

/**
 * Fetch several refs from one remote in a single `remote.fetch` round-trip.
 * Each destination ref is cleared first so absent remote refs resolve to
 * `undefined` without failing the batch.
 */
export const fetchRefs = (repository: Repository, request: FetchRefs) =>
  Effect.gen(function* () {
    if (request.refs.length === 0) return new Map<string, Sha>();
    // Single libgit2 Repository handle: ref deletions and reads stay serial.
    yield* Effect.forEach(
      request.refs,
      ({ into }) => deleteRef(repository, into),
      { concurrency: 1, discard: true },
    );
    yield* withRemote(repository, request.remote, (remote) =>
      attemptAsync(
        `fetch ${String(request.refs.length)} refs from ${request.remote}`,
        (signal) =>
          remote.fetch(
            request.refs.map(({ into, ref }) => `+${ref}:${into}`),
            { fetch: fetchOptions(request.credential) },
            signal,
          ),
      ),
    );
    const resolved = yield* Effect.forEach(
      request.refs,
      ({ into, ref }) =>
        target(repository, into).pipe(
          Effect.map((value) =>
            value === undefined ? [] : ([[ref, value]] as const),
          ),
        ),
      { concurrency: 1 },
    );
    return new Map(resolved.flat());
  });

/**
 * Fetch one remote ref into `into` and resolve it. `undefined` means the remote
 * has no such ref: libgit2 fetches nothing for a missing ref, so the local ref
 * is cleared first and its absence afterwards is the answer.
 */
export const fetchRef = (repository: Repository, request: FetchRef) =>
  fetchRefs(repository, {
    ...(request.credential === undefined
      ? {}
      : { credential: request.credential }),
    refs: [{ into: request.into, ref: request.ref }],
    remote: request.remote,
  }).pipe(Effect.map((resolved) => resolved.get(request.ref)));

export interface FetchPattern {
  readonly credential?: Es.Credential;
  /** A Carry-owned local prefix; refs under it are replaced by the fetch. */
  readonly into: string;
  /** A remote prefix such as `refs/carry/backups/`. */
  readonly prefix: string;
  readonly remote: string;
}

/**
 * Fetch every remote ref under `prefix` into `into`, keyed by the remote name.
 * Local refs under `into` are cleared first, so the result is exactly what the
 * remote holds.
 */
export const fetchPattern = (repository: Repository, request: FetchPattern) =>
  Effect.gen(function* () {
    const existing = yield* listRefs(repository, request.into);
    yield* Effect.forEach(
      [...existing.keys()],
      (name) => deleteRef(repository, name),
      { concurrency: 1, discard: true },
    );
    yield* withRemote(repository, request.remote, (remote) =>
      attemptAsync(
        `fetch ${request.prefix}* from ${request.remote}`,
        (signal) =>
          remote.fetch(
            [`+${request.prefix}*:${request.into}*`],
            { fetch: fetchOptions(request.credential) },
            signal,
          ),
      ),
    );
    const local = yield* listRefs(repository, request.into);
    return new Map(
      [...local].map(([name, sha]) => [
        `${request.prefix}${name.slice(request.into.length)}`,
        sha,
      ]),
    );
  });

export interface Push {
  readonly credential?: Es.Credential;
  readonly remote: string;
  /**
   * Force-update each destination ref to its commit, without a lease; an update
   * without `to` deletes the ref.
   */
  readonly updates: readonly { readonly ref: string; readonly to?: Sha }[];
}

/**
 * Push commits to remote refs. libgit2 has no atomic push and its negotiation
 * callback cannot abort a push, so this offers neither a lease nor atomicity;
 * callers that need them use a forge transaction.
 */
export const push = (repository: Repository, request: Push) =>
  withRemote(repository, request.remote, (remote) =>
    attemptAsync(`push to ${request.remote}`, (signal) =>
      remote.push(
        request.updates.map(({ ref, to }) =>
          to === undefined ? `:${ref}` : `+${to}:${ref}`,
        ),
        request.credential === undefined
          ? {}
          : { credential: request.credential },
        signal,
      ),
    ),
  );

/** Detached heads do not name a patch branch. */
export const currentBranch = (repository: Repository) =>
  attempt("read current branch", () =>
    repository.headDetached() ? undefined : repository.head().name(),
  );
