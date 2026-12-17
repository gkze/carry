/*
 * Git through libgit2 (es-git), with one failure type. No `git` process runs:
 * libgit2 opens repositories by explicit path, so repository-locating
 * environment variables such as `GIT_DIR` cannot redirect an operation.
 */
import * as Es from "@gkze/carry-es-git";
import { Effect, Redacted, Schema, Struct } from "effect";

import { Sha } from "@carry/domain/identifiers";

import { failureDetails, isTransient, Libgit2Meta } from "./failure";

export class GitError extends Schema.TaggedError<GitError>()("GitError", {
  ...Struct.map(Libgit2Meta.fields, Schema.optionalKey),
  /** What Carry asked libgit2 to do. */
  operation: Schema.String,
  reason: Schema.String,
}) {
  public override get message() {
    return `${this.operation}: ${this.reason}`;
  }
}

/** Whether an `fs` error indicates a missing path (`ENOENT`). */
export const isMissing = (cause: unknown) =>
  typeof cause === "object" &&
  cause !== null &&
  "code" in cause &&
  cause.code === "ENOENT";

export const isTransientGitError = (error: GitError) => isTransient(error);

export interface SignatureInput {
  readonly email: string;
  readonly name: string;
  /** Seconds since the epoch. libgit2 bindings do not expose the offset. */
  readonly timestamp: number;
}

/** Convert a Carry identity into the libgit2 signature payload (UTC). */
export const toSignature = ({ email, name, timestamp }: SignatureInput) => ({
  email,
  name,
  timeOptions: { offset: 0, timestamp },
});

const toGitError = (operation: string, cause: unknown) =>
  new GitError({ operation, ...failureDetails(cause) });

/** Run one synchronous libgit2 call, converting a throw into `GitError`. */
export const attempt = <A>(operation: string, run: () => A) =>
  Effect.try({ catch: (cause) => toGitError(operation, cause), try: run });

/** Run one asynchronous libgit2 call, mapping a rejection to `GitError`. */
export const attemptAsync = <A>(
  operation: string,
  run: (signal: AbortSignal) => Promise<A>,
) =>
  Effect.tryPromise({
    catch: (cause) => toGitError(operation, cause),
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

/** Use configured remotes by name and keep URL/path remotes out of config. */
export const withRemote = <A, E, R>(
  repository: Repository,
  location: string,
  use: (remote: Es.Remote) => Effect.Effect<A, E, R>,
) =>
  attempt(`open remote ${location}`, () =>
    repository.remoteNames().includes(location)
      ? repository.getRemote(location)
      : repository.remoteAnonymous(location),
  ).pipe(Effect.flatMap(use));

export type Credential = Es.Credential;

/** Named remotes may send pushes to a different repository. */
export const remoteDestinations = (repository: Repository, location: string) =>
  attempt(`read remote ${location}`, () => {
    if (!repository.remoteNames().includes(location))
      return { fork: location, push: location };
    const remote = repository.getRemote(location);
    const fork = remote.url();
    return { fork, push: remote.pushurl() ?? fork };
  });

export const remoteUrl = (repository: Repository, location: string) =>
  remoteDestinations(repository, location).pipe(Effect.map(({ fork }) => fork));
