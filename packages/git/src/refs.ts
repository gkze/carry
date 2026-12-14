/* Reading, writing, fetching, and pushing refs. */
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";
import type * as Es from "es-git";

import type { Sha } from "@carry/domain/identifiers";

import {
  attempt,
  attemptAsync,
  GitError,
  isMissing,
  toSha,
  withRemote,
} from "./repository";
import type { Repository } from "./repository";

/** The commit a local ref points at, or `undefined` when it is absent. */
export const target = (repository: Repository, ref: string) =>
  attempt(`read ${ref}`, () => repository.findReference(ref)?.target()).pipe(
    Effect.flatMap((value) =>
      typeof value === "string"
        ? toSha(`read ${ref}`, value)
        : Effect.undefined,
    ),
  );

/** Remove a local ref if it exists. */
export const deleteRef = (repository: Repository, ref: string) =>
  attempt(`delete ${ref}`, () => {
    repository.findReference(ref)?.delete();
  });

/**
 * Point a local ref at a commit, replacing any value. The bindings create only
 * branches and tags, so this creates a scratch tag and renames it into place.
 * Each call uses its own scratch name, so concurrent writers never exchange
 * values, and a failed rename removes the scratch tag again.
 */
export const setRef = (repository: Repository, ref: string, commit: Sha) =>
  Effect.gen(function* () {
    const scratch = `carry-scratch-${randomUUID()}`;
    const scratchRef = `refs/tags/${scratch}`;
    yield* attempt(`set ${ref}`, () => {
      repository.createLightweightTag(scratch, repository.getObject(commit), {
        force: true,
      });
    });
    yield* attempt(`set ${ref}`, () => {
      repository.getReference(scratchRef).rename(ref, { force: true });
    }).pipe(
      Effect.onError(() =>
        deleteRef(repository, scratchRef).pipe(
          Effect.tapError((cleanup) =>
            Effect.logWarning(
              `could not remove scratch tag ${scratchRef}: ${cleanup.message}`,
            ),
          ),
          Effect.ignore,
        ),
      ),
    );
  });

const packedLine = /^(?<sha>[0-9a-f]{40}) (?<name>\S+)$/u;

/** Loose ref files under `directory`, named relative to the Git directory. */
const looseRefs = async (gitDirectory: string, directory: string) => {
  const entries = await fs
    .readdir(path.join(gitDirectory, directory), {
      recursive: true,
      withFileTypes: true,
    })
    .catch((error: unknown) => {
      if (isMissing(error)) return [];
      throw error;
    });
  const files = entries
    .filter((entry) => entry.isFile() && !entry.name.endsWith(".lock"))
    .map((entry) => path.join(entry.parentPath, entry.name));
  const read = await Promise.all(
    files.map(async (file): Promise<readonly [string, string] | undefined> => {
      const value = await fs.readFile(file, "utf8").catch((error: unknown) => {
        if (isMissing(error)) return;
        throw error;
      });
      return value === undefined
        ? undefined
        : [
            path.relative(gitDirectory, file).split(path.sep).join("/"),
            value.trim(),
          ];
    }),
  );
  return read.filter((entry) => entry !== undefined);
};

/**
 * Every local ref under `prefix` and its commit. The bindings cannot list
 * references, so this reads loose refs and `packed-refs` from the repository's
 * Git directory; Carry lists only refs it owns, which are never symbolic.
 */
export const listRefs = (repository: Repository, prefix: string) =>
  prefix.startsWith("refs/")
    ? attemptAsync(`list ${prefix}`, async () => {
        const gitDirectory = repository.path();
        const packed = await fs
          .readFile(path.join(gitDirectory, "packed-refs"), "utf8")
          .catch((error: unknown) => {
            if (isMissing(error)) return "";
            throw error;
          });
        const packedEntries = packed.split("\n").flatMap((line) => {
          const { name, sha } = packedLine.exec(line)?.groups ?? {};
          return name?.startsWith(prefix) === true && sha !== undefined
            ? ([[name, sha]] as const)
            : [];
        });
        const directory = prefix.slice(0, prefix.lastIndexOf("/") + 1);
        const looseEntries = (await looseRefs(gitDirectory, directory)).filter(
          ([name]) => name.startsWith(prefix),
        );
        return [...new Map([...packedEntries, ...looseEntries])];
      }).pipe(
        Effect.flatMap((entries) =>
          Effect.all(
            entries.map(([name, value]) =>
              toSha(`list ${prefix}`, value).pipe(
                Effect.map((sha) => [name, sha] as const),
              ),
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
