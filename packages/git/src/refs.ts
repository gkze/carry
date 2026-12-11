/* Reading, writing, fetching, and pushing refs. */
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";
import type * as Es from "es-git";

import type { Sha } from "@carry/domain/identifiers";

import { attempt, attemptAsync, toSha, withRemote } from "./repository";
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

/** Resolve a revision that must name a commit. */
export const resolve = (repository: Repository, revision: string) =>
  attempt(`resolve ${revision}`, () =>
    repository.getCommit(repository.revparseSingle(revision)).id(),
  ).pipe(Effect.flatMap((id) => toSha(`resolve ${revision}`, id)));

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
  attempt(`set ${ref}`, () => {
    const scratch = `carry-scratch-${randomUUID()}`;
    repository.createLightweightTag(scratch, repository.getObject(commit), {
      force: true,
    });
    try {
      repository
        .getReference(`refs/tags/${scratch}`)
        .rename(ref, { force: true });
    } catch (error) {
      try {
        repository.findReference(`refs/tags/${scratch}`)?.delete();
      } catch {
        /* Preserve the primary rename error if scratch cleanup also fails. */
      }
      throw error;
    }
  });

const packedLine = /^(?<sha>[0-9a-f]{40}) (?<name>\S+)$/u;

const isMissing = (cause: unknown) =>
  typeof cause === "object" &&
  cause !== null &&
  "code" in cause &&
  cause.code === "ENOENT";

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
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
  return Promise.all(
    files.map(async (file): Promise<[string, string]> => [
      path.relative(gitDirectory, file).split(path.sep).join("/"),
      (await fs.readFile(file, "utf8")).trim(),
    ]),
  );
};

/**
 * Every local ref under `prefix` and its commit. The bindings cannot list
 * references, so this reads loose refs and `packed-refs` from the repository's
 * Git directory; Carry lists only refs it owns, which are never symbolic.
 */
export const listRefs = (repository: Repository, prefix: string) =>
  attemptAsync(`list ${prefix}`, async () => {
    const gitDirectory = repository.path();
    const values = new Map<string, string>();
    const packed = await fs
      .readFile(path.join(gitDirectory, "packed-refs"), "utf8")
      .catch((error: unknown) => {
        if (isMissing(error)) return "";
        throw error;
      });
    for (const line of packed.split("\n")) {
      const { name, sha } = packedLine.exec(line)?.groups ?? {};
      if (name?.startsWith(prefix) === true && sha !== undefined)
        values.set(name, sha);
    }
    const directory = prefix.slice(0, prefix.lastIndexOf("/") + 1);
    for (const [name, sha] of await looseRefs(gitDirectory, directory))
      if (name.startsWith(prefix)) values.set(name, sha);
    return [...values];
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
  );

export interface FetchRef {
  readonly credential?: Es.Credential;
  /** A Carry-owned local ref, replaced by the fetch. */
  readonly into: string;
  readonly ref: string;
  /** A configured remote name, a URL, or a path. */
  readonly remote: string;
}

/**
 * Fetch one remote ref into `into` and resolve it. `undefined` means the remote
 * has no such ref: libgit2 fetches nothing for a missing ref, so the local ref
 * is cleared first and its absence afterwards is the answer.
 */
export const fetchRef = (repository: Repository, request: FetchRef) =>
  Effect.gen(function* () {
    yield* deleteRef(repository, request.into);
    yield* withRemote(repository, request.remote, (remote) =>
      attemptAsync(`fetch ${request.ref} from ${request.remote}`, (signal) =>
        remote.fetch(
          [`+${request.ref}:${request.into}`],
          {
            fetch: {
              downloadTags: "None",
              ...(request.credential === undefined
                ? {}
                : { credential: request.credential }),
            },
          },
          signal,
        ),
      ),
    );
    return yield* target(repository, request.into);
  });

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
    for (const name of (yield* listRefs(repository, request.into)).keys())
      yield* deleteRef(repository, name);
    yield* withRemote(repository, request.remote, (remote) =>
      attemptAsync(
        `fetch ${request.prefix}* from ${request.remote}`,
        (signal) =>
          remote.fetch(
            [`+${request.prefix}*:${request.into}*`],
            {
              fetch: {
                downloadTags: "None",
                ...(request.credential === undefined
                  ? {}
                  : { credential: request.credential }),
              },
            },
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
