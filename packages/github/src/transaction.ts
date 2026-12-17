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
import { Effect, Redacted, Result, Schema } from "effect";

import { RepositoryId, UpdateRefs } from "#operations";
import { Sha } from "@carry/domain/identifiers";
import { ForgeError, PromotionRejected } from "@carry/engine/errors";
import { RefTransaction } from "@carry/engine/transaction";
import type { RefChange } from "@carry/engine/transaction";
import { fetchPattern, fetchRefs, push } from "@carry/git/refs";
import { open, tokenCredential } from "@carry/git/repository";
import type { Repository } from "@carry/git/repository";

import { GitHubEndpoint, isForgeReplyError } from "./remote";
import type { GitHubRepository, GitHubServer } from "./remote";

/** The length of a SHA-1 object name in hexadecimal digits. */
const objectNameLength = 40;

/** GitHub's object name for "this ref must not exist" and "delete it". */
const absent = Sha.make("0".repeat(objectNameLength));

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
  readonly serverUrl: typeof GitHubServer.Type;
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

const forgeFailure = (cause: unknown) =>
  new ForgeError({
    reason: cause instanceof Error ? cause.message : String(cause),
  });

const errorsOf = (reply: typeof Reply.Type) =>
  (reply.errors ?? []).map(({ message }) => message).join("; ");

export const graphql = <Variables>(
  options: Pick<GitHubOptions, "endpoint" | "send" | "token">,
  operation: {
    readonly document: string;
    readonly variables: Schema.Codec<Variables, unknown>;
  },
  input: NoInfer<Variables>,
) =>
  Effect.gen(function* () {
    const variables = yield* Schema.encodeEffect(operation.variables)(
      input,
    ).pipe(Effect.mapError(forgeFailure));
    const send: Send = options.send ?? ((url, request) => fetch(url, request));
    const raw = yield* Effect.tryPromise({
      catch: forgeFailure,
      try: async (signal) => {
        const response = await send(options.endpoint, {
          body: JSON.stringify({ query: operation.document, variables }),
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
    const reply = yield* graphql(options, RepositoryId, options.target);
    if (reply.errors !== undefined && reply.errors.length > 0)
      return yield* new ForgeError({ reason: errorsOf(reply) });
    const data = yield* Schema.decodeUnknownEffect(RepositoryId.result)(
      reply.data,
    ).pipe(Effect.mapError(forgeFailure));
    if (data.repository === null)
      return yield* new ForgeError({ reason: "GitHub returned no repository" });
    return data.repository.id;
  });

const refUpdate = (name: string, afterOid: Sha, beforeOid: Sha) => ({
  afterOid,
  beforeOid,
  force: true,
  name,
});

export const github = (options: GitHubOptions) => {
  const { name: repositoryName, owner } = options.target;
  const serverUrl = options.serverUrl.href.replace(/\/+$/u, "");
  const remote = `${serverUrl}/${owner}/${repositoryName}.git`;
  const credential = tokenCredential(options.token);
  const readFrom = (repository: Repository, refs: readonly string[]) =>
    fetchRefs(repository, {
      credential,
      refs: refs.map((ref, index) => ({
        into: `${options.staging}/read/${String(index)}`,
        ref,
      })),
      remote,
    });
  const apply = (changes: readonly RefChange[]) =>
    Effect.gen(function* () {
      if (changes.length === 0) return;
      const endpoint = yield* Schema.decodeUnknownEffect(GitHubEndpoint)(
        options.endpoint,
      ).pipe(
        Effect.mapError(
          () => new ForgeError({ reason: "invalid GitHub GraphQL URL" }),
        ),
      );
      const request = { ...options, endpoint: endpoint.href };
      const id = yield* repositoryId(request);
      const staged = changes.flatMap((change, index) =>
        change.to === undefined
          ? []
          : [{ ref: `${options.staging}/${String(index)}`, to: change.to }],
      );
      const repository = yield* open(options.repository);
      const refUpdates = [
        ...changes.map(({ expected, ref, to }) =>
          refUpdate(ref, to ?? absent, expected ?? absent),
        ),
        ...staged.map(({ ref, to }) => refUpdate(ref, absent, to)),
      ];
      const mutation = Effect.gen(function* () {
        if (staged.length > 0)
          yield* push(repository, { credential, remote, updates: staged });
        const reply = yield* graphql(request, UpdateRefs, {
          input: { refUpdates, repositoryId: id },
        });
        if (reply.errors !== undefined && reply.errors.length > 0)
          return yield* isForgeReplyError(reply.errors)
            ? new ForgeError({ reason: errorsOf(reply) })
            : new PromotionRejected({ reason: errorsOf(reply) });
        const data = Schema.decodeUnknownResult(UpdateRefs.result)(reply.data);
        if (Result.isFailure(data) || data.success.updateRefs === null)
          return yield* new PromotionRejected({
            reason: "GitHub's reply does not confirm the ref updates",
          });
        const after = yield* readFrom(
          repository,
          refUpdates.map(({ name }) => name),
        );
        const unmoved = refUpdates.filter(
          ({ name, afterOid }) => (after.get(name) ?? absent) !== afterOid,
        );
        if (unmoved.length > 0)
          return yield* new PromotionRejected({
            reason:
              "GitHub reported success, but these refs do not hold their new " +
              `values: ${unmoved.map(({ name }) => name).join(", ")}`,
          });
      });
      // A failed push can stage only a subset. Leave unrelated values alone.
      const unstage = Effect.gen(function* () {
        if (staged.length === 0) return;
        const refs = yield* readFrom(
          repository,
          staged.map(({ ref }) => ref),
        );
        const updates = staged.flatMap(({ ref, to }) =>
          refs.get(ref) === to ? [{ ref }] : [],
        );
        if (updates.length > 0)
          yield* push(repository, { credential, remote, updates });
      }).pipe(
        Effect.tapError((error) =>
          Effect.logWarning(`staging cleanup failed: ${error.message}`),
        ),
        Effect.ignore,
      );
      yield* mutation.pipe(Effect.onError(() => unstage));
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
