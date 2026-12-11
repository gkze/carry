/*
 * Git through libgit2 (es-git), with one failure type. No `git` process runs:
 * libgit2 opens repositories by explicit path, so repository-locating
 * environment variables such as `GIT_DIR` cannot redirect an operation.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import nodePath from "node:path";

import { Effect, Redacted, Schema } from "effect";
import * as Es from "es-git";

import { Sha } from "@carry/domain/identifiers";

export class GitError extends Schema.TaggedError<GitError>()("GitError", {
  /** What Carry asked libgit2 to do. */
  operation: Schema.String,
  reason: Schema.String,
}) {
  public override get message() {
    return `${this.operation}: ${this.reason}`;
  }
}

const reasonOf = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

/** Run one synchronous libgit2 call, converting a throw into `GitError`. */
export const attempt = <A>(operation: string, run: () => A) =>
  Effect.try({
    catch: (cause) => new GitError({ operation, reason: reasonOf(cause) }),
    try: run,
  });

/** Run one asynchronous libgit2 call, mapping a rejection to `GitError`. */
export const attemptAsync = <A>(
  operation: string,
  run: (signal: AbortSignal) => Promise<A>,
) =>
  Effect.tryPromise({
    catch: (cause) => new GitError({ operation, reason: reasonOf(cause) }),
    try: run,
  });

export type Repository = Es.Repository;

/** Open the repository at `path`; no parent-directory discovery. */
export const open = (path: string) =>
  attemptAsync(`open ${path}`, (signal) =>
    Es.openRepository(path, { noSearch: true }, signal),
  );

/** Create an empty bare repository at `path`. */
export const initBare = (path: string) =>
  attemptAsync(`create ${path}`, (signal) =>
    Es.initRepository(path, { bare: true }, signal),
  );

/** Decode an object name libgit2 returned. */
export const toSha = (operation: string, value: string | null | undefined) =>
  Schema.decodeUnknownEffect(Sha)(value).pipe(
    Effect.mapError(
      () =>
        new GitError({
          operation,
          reason: `expected an object name, got ${String(value)}`,
        }),
    ),
  );

/**
 * HTTPS credentials for a forge. The token is the password; GitHub accepts any
 * user name with an installation or fine-grained token.
 */
export const tokenCredential = (token: Redacted.Redacted): Es.Credential => ({
  password: Redacted.value(token),
  type: "Plain",
  username: "x-access-token",
});

/** Whether `location` names a configured remote rather than a URL or path. */
const remoteName = (repository: Repository, location: string) =>
  repository.remoteNames().includes(location) ? location : undefined;

/** A unique scratch remote name so concurrent callers never collide. */
const scratchRemote = () => `carry-${randomUUID()}`;

/**
 * Use a remote for one operation. A configured remote name is used as is; a URL
 * or path gets a scratch remote that is removed from the repository's
 * configuration afterwards, because libgit2 bindings expose no anonymous
 * remotes.
 */
export const withRemote = <A, E, R>(
  repository: Repository,
  location: string,
  use: (remote: Es.Remote) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const named = yield* attempt(`list remotes for ${location}`, () =>
      remoteName(repository, location),
    );
    if (named !== undefined) {
      const remote = yield* attempt(`find remote ${named}`, () =>
        repository.getRemote(named),
      );
      return yield* use(remote);
    }
    const name = scratchRemote();
    return yield* Effect.acquireUseRelease(
      attempt(`add remote for ${location}`, () =>
        repository.createRemote(name, location),
      ),
      use,
      () =>
        attemptAsync(`remove remote for ${location}`, async () => {
          const config = repository.config();
          for (const key of ["url", "fetch"]) {
            const entry = `remote.${name}.${key}`;
            let present = false;
            for (const found of config.entries(entry))
              present ||= found.name === entry;
            if (present) config.removeMultivar(entry, ".*");
          }
          await fs.rm(
            nodePath.join(repository.path(), "refs", "remotes", name),
            { force: true, recursive: true },
          );
        }).pipe(
          Effect.tapError((error) =>
            Effect.logWarning(
              `could not remove scratch remote ${name}: ${error.message}`,
            ),
          ),
          Effect.ignore,
        ),
    ).pipe(Effect.scoped);
  });

export type Credential = Es.Credential;

/** The URL behind a configured remote name, or the location itself. */
export const remoteUrl = (repository: Repository, location: string) =>
  attempt(`read remote ${location}`, () =>
    repository.remoteNames().includes(location)
      ? repository.getRemote(location).url()
      : location,
  );
