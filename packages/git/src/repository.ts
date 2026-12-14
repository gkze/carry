/*
 * Git through libgit2 (es-git), with one failure type. No `git` process runs:
 * libgit2 opens repositories by explicit path, so repository-locating
 * environment variables such as `GIT_DIR` cannot redirect an operation.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import nodePath from "node:path";

import { Effect, Option, Redacted, Schema, SchemaGetter } from "effect";
import * as Es from "es-git";

import { Sha } from "@carry/domain/identifiers";

/**
 * Structured libgit2 error metadata parsed from `git2-rs`'s `Display` format
 * (`...; class=<ErrorClass> (<n>)[; code=<ErrorCode> (<n>)]`), because es-git
 * flattens every `git2::Error` into a plain `GenericFailure` Error message.
 */
export const Libgit2Meta = Schema.Struct({
  gitClass: Schema.NonEmptyString,
  gitCode: Schema.optionalKey(Schema.NonEmptyString),
});
export type Libgit2Meta = typeof Libgit2Meta.Type;

const libgit2Pattern = new RegExp(
  String.raw`; class=(?<gitClass>[A-Za-z0-9]+) \(-?\d+\)` +
    String.raw`(?:; code=(?<gitCode>[A-Za-z0-9]+) \(-?\d+\))?$`,
  "u",
);

const Libgit2Message = Schema.String.check(
  Schema.isPattern(libgit2Pattern),
).pipe(
  Schema.decodeTo(Libgit2Meta, {
    decode: SchemaGetter.transform((message) => {
      const { gitClass = "None", gitCode } =
        libgit2Pattern.exec(message)?.groups ?? {};
      return gitCode === undefined ? { gitClass } : { gitClass, gitCode };
    }),
    encode: SchemaGetter.transform(({ gitClass, gitCode }) => {
      const suffix = gitCode === undefined ? "" : `; code=${gitCode} (0)`;
      return `; class=${gitClass} (0)${suffix}`;
    }),
  }),
);

const decodeLibgit2Meta = Schema.decodeUnknownOption(Libgit2Message);

export class GitError extends Schema.TaggedError<GitError>()("GitError", {
  /** Parsed libgit2 error class, when the error came from libgit2. */
  gitClass: Schema.optionalKey(Schema.NonEmptyString),
  /** Parsed libgit2 error code, when libgit2 reported one. */
  gitCode: Schema.optionalKey(Schema.NonEmptyString),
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

/** Whether libgit2 reported `GIT_ENOTFOUND` (`code=NotFound`). */
export const isNotFoundGitError = (error: GitError) =>
  error.gitCode === "NotFound";

const transientClasses: ReadonlySet<string> = new Set([
  "Http",
  "Net",
  "Ssh",
  "Ssl",
]);
const transientCodes: ReadonlySet<string> = new Set([
  "Auth",
  "Certificate",
  "Retry",
  "Timeout",
]);
const deterministicHttpStatus = /status code: 4(?!29)\d\d/iu;

/**
 * Whether a libgit2 `GitError` represents a transient transport, network, or
 * remote-server failure rather than a deterministic local or configuration
 * defect.
 */
export const isTransientGitError = (error: GitError) => {
  if (error.gitCode !== undefined && transientCodes.has(error.gitCode))
    return true;
  if (error.gitClass === "Os") return error.gitCode !== "NotFound";
  if (error.gitClass === undefined || !transientClasses.has(error.gitClass))
    return false;
  if (
    error.gitClass === "Net" &&
    error.reason.toLowerCase().includes("unsupported url protocol")
  )
    return false;
  return !(
    error.gitClass === "Http" && deterministicHttpStatus.test(error.reason)
  );
};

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

const reasonOf = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

const toGitError = (operation: string, cause: unknown) => {
  const reason = reasonOf(cause);
  const meta = decodeLibgit2Meta(reason);
  return new GitError({
    operation,
    reason,
    ...(Option.isSome(meta) ? meta.value : {}),
  });
};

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
          ["url", "fetch"]
            .map((key) => `remote.${name}.${key}`)
            .filter((entry) =>
              [...config.entries(entry)].some((found) => found.name === entry),
            )
            .map((entry) => {
              config.removeMultivar(entry, ".*");
              return entry;
            });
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
    );
  });

export type Credential = Es.Credential;

/** The URL behind a configured remote name, or the location itself. */
export const remoteUrl = (repository: Repository, location: string) =>
  attempt(`read remote ${location}`, () =>
    repository.remoteNames().includes(location)
      ? repository.getRemote(location).url()
      : location,
  );
