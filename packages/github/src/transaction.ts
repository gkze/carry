/*
 * Atomic, leased ref transaction on GitHub: push objects to run-scoped staging
 * refs, move every ref with `beforeOid` leases in one `updateRefs` mutation,
 * read refs back over Git to confirm, and delete staging refs either way.
 *
 * Reads and prefix listings go over Git rather than GraphQL because GitHub's
 * GraphQL `ref` and `refs` fields only expose `refs/heads/`, `refs/tags/`, and
 * `refs/pull/`; they return empty for custom namespaces such as
 * `refs/carry/backups/`, whereas `updateRefs` and Git fetch handle all refs.
 */
import { Effect, Exit, Redacted, Schema } from "effect";

import type { Sha } from "@carry/domain/identifiers";
import { ForgeError, PromotionRejected } from "@carry/engine/errors";
import { RefTransaction } from "@carry/engine/transaction";
import type { RefChange } from "@carry/engine/transaction";
import { fetchPattern, fetchRef, push } from "@carry/git/refs";
import { open, tokenCredential } from "@carry/git/repository";
import type { Repository } from "@carry/git/repository";

import { isForgeReplyError } from "./remote";
import type { GitHubRepository } from "./remote";

/** The length of a SHA-1 object name in hexadecimal digits. */
const objectNameLength = 40;

/** GitHub's object name for "this ref must not exist" and "delete it". */
const absent = "0".repeat(objectNameLength);

export interface GraphQLRequest {
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly method: "POST";
  readonly signal?: AbortSignal;
}

/** The part of `fetch` the transaction uses; tests substitute it. */
export type Send = (
  url: string,
  request: GraphQLRequest,
) => Promise<{
  readonly json: () => Promise<unknown>;
  readonly ok: boolean;
  readonly status: number;
}>;

export interface GitHubOptions {
  /** The GraphQL endpoint, such as `https://api.github.com/graphql`. */
  readonly endpoint: string;
  /** The local checkout that holds the objects to publish. */
  readonly repository: string;
  readonly send?: Send;
  /** The server, such as `https://github.com`, for the staging push. */
  readonly serverUrl: string;
  /** The ref prefix for this promotion's staging refs. */
  readonly staging: string;
  readonly target: GitHubRepository;
  readonly token: Redacted.Redacted;
}

const Reply = Schema.Struct({
  data: Schema.optionalKey(Schema.Unknown),
  errors: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        message: Schema.String,
        type: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});

const RepositoryData = Schema.Struct({
  repository: Schema.Struct({ id: Schema.String }),
});

const forgeFailure = (cause: unknown) =>
  new ForgeError({
    reason: cause instanceof Error ? cause.message : String(cause),
  });

const errorsOf = (reply: typeof Reply.Type) =>
  (reply.errors ?? []).map(({ message }) => message).join("; ");

const graphql = (
  options: GitHubOptions,
  query: string,
  variables: Readonly<Record<string, unknown>>,
) =>
  Effect.gen(function* () {
    const send: Send = options.send ?? ((url, request) => fetch(url, request));
    const raw = yield* Effect.tryPromise({
      catch: forgeFailure,
      try: async (signal) => {
        const response = await send(options.endpoint, {
          body: JSON.stringify({ query, variables }),
          headers: {
            authorization: `bearer ${Redacted.value(options.token)}`,
            "content-type": "application/json",
          },
          method: "POST",
          signal,
        });
        if (!response.ok)
          throw new Error(`GitHub answered HTTP ${String(response.status)}`);
        return response.json();
      },
    });
    return yield* Schema.decodeUnknownEffect(Reply)(raw).pipe(
      Effect.mapError(forgeFailure),
    );
  });

/** The repository's GraphQL node ID, required by `updateRefs`. */
const repositoryId = (options: GitHubOptions) =>
  Effect.gen(function* () {
    const reply = yield* graphql(
      options,
      "query($owner: String!, $name: String!) " +
        "{ repository(owner: $owner, name: $name) { id } }",
      { name: options.target.name, owner: options.target.owner },
    );
    if (reply.errors !== undefined && reply.errors.length > 0)
      return yield* new ForgeError({ reason: errorsOf(reply) });
    const data = yield* Schema.decodeUnknownEffect(RepositoryData)(
      reply.data,
    ).pipe(Effect.mapError(forgeFailure));
    return data.repository.id;
  });

const refUpdate = (name: string, afterOid: string, beforeOid: string) => ({
  afterOid,
  beforeOid,
  force: true,
  name,
});

const MutationData = Schema.Struct({
  updateRefs: Schema.Struct({ clientMutationId: Schema.NullOr(Schema.String) }),
});

export const github = (options: GitHubOptions) => {
  const { name, owner } = options.target;
  const serverUrl = options.serverUrl.replace(/\/+$/u, "");
  const remote = `${serverUrl}/${owner}/${name}.git`;
  const credential = tokenCredential(options.token);
  const readFrom = (repository: Repository, refs: readonly string[]) =>
    Effect.gen(function* () {
      const values = new Map<string, Sha>();
      for (const [index, ref] of refs.entries()) {
        const value = yield* fetchRef(repository, {
          credential,
          into: `${options.staging}/read/${String(index)}`,
          ref,
          remote,
        });
        if (value !== undefined) values.set(ref, value);
      }
      return values;
    });
  const apply = (changes: readonly RefChange[]) =>
    Effect.gen(function* () {
      if (changes.length === 0) return;
      const id = yield* repositoryId(options);
      const staged = changes.flatMap((change, index) =>
        change.to === undefined
          ? []
          : [{ ref: `${options.staging}/${String(index)}`, to: change.to }],
      );
      const repository = yield* open(options.repository);
      yield* push(repository, { credential, remote, updates: staged });
      const refUpdates = [
        ...changes.map(({ expected, ref, to }) =>
          refUpdate(ref, to ?? absent, expected ?? absent),
        ),
        ...staged.map(({ ref, to }) => refUpdate(ref, absent, to)),
      ];
      const mutation = Effect.gen(function* () {
        const reply = yield* graphql(
          options,
          "mutation($input: UpdateRefsInput!) " +
            "{ updateRefs(input: $input) { clientMutationId } }",
          { input: { refUpdates, repositoryId: id } },
        );
        if (reply.errors !== undefined && reply.errors.length > 0)
          return yield* isForgeReplyError(reply.errors)
            ? new ForgeError({ reason: errorsOf(reply) })
            : new PromotionRejected({ reason: errorsOf(reply) });
        yield* Schema.decodeUnknownEffect(MutationData)(reply.data).pipe(
          Effect.mapError(
            () =>
              new PromotionRejected({
                reason: "GitHub's reply does not confirm the ref updates",
              }),
          ),
        );
      });
      const unstage = push(repository, {
        credential,
        remote,
        updates: staged.map(({ ref }) => ({ ref })),
      }).pipe(
        Effect.tapError((error) =>
          Effect.logWarning(`staging cleanup failed: ${error.message}`),
        ),
        Effect.ignore,
      );
      yield* mutation.pipe(
        Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : unstage)),
      );
      const after = yield* readFrom(
        repository,
        changes.map(({ ref }) => ref),
      );
      const unmoved = changes.filter(({ ref, to }) => after.get(ref) !== to);
      if (unmoved.length > 0)
        return yield* new PromotionRejected({
          reason:
            "GitHub reported success, but these refs do not hold their new " +
            `values: ${unmoved.map(({ ref }) => ref).join(", ")}`,
        });
    });
  return RefTransaction.of({
    apply,
    guarantee: "atomic",
    list: (prefix) =>
      open(options.repository).pipe(
        Effect.flatMap((repository) =>
          fetchPattern(repository, {
            credential,
            into: `${options.staging}/list/`,
            prefix,
            remote,
          }),
        ),
      ),
    read: (refs) =>
      open(options.repository).pipe(
        Effect.flatMap((repository) => readFrom(repository, refs)),
      ),
  });
};
