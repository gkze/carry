/*
 * Atomic, leased ref transaction on GitHub: push objects to run-scoped staging
 * refs, move every ref with `beforeOid` leases in one `updateRefs` mutation,
 * read refs back to confirm, and delete staging refs either way.
 */
import { Effect, Exit, Option, Redacted, Schema } from "effect";

import { Sha } from "@carry/domain/identifiers";
import { ForgeError, PromotionRejected } from "@carry/engine/errors";
import { RefTransaction } from "@carry/engine/transaction";
import type { RefChange } from "@carry/engine/transaction";
import { push } from "@carry/git/refs";
import { open, tokenCredential } from "@carry/git/repository";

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

const Oid = Schema.Struct({ oid: Sha });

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

const RefTarget = Schema.NullOr(Schema.Struct({ target: Oid }));

const RefsData = Schema.Struct({
  repository: Schema.Struct({
    id: Schema.String,
    refs: Schema.Array(RefTarget),
  }),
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

/**
 * The repository's node ID and each ref's current target. Refs are aliased
 * fields whose names are variables, so no ref name is spliced into the query.
 */
const readRefs = (options: GitHubOptions, refs: readonly string[]) =>
  Effect.gen(function* () {
    const names = refs.map((_, index) => `q${String(index)}`);
    const parameters = names.map((name) => `, $${name}: String!`).join("");
    const fields = names
      .map((name) => `${name}: ref(qualifiedName: $${name}) { target { oid } }`)
      .join(" ");
    const reply = yield* graphql(
      options,
      `query($owner: String!, $name: String!${parameters}) ` +
        `{ repository(owner: $owner, name: $name) { id ${fields} } }`,
      {
        name: options.target.name,
        owner: options.target.owner,
        ...Object.fromEntries(names.map((name, index) => [name, refs[index]])),
      },
    );
    if (reply.errors !== undefined && reply.errors.length > 0)
      return yield* new ForgeError({ reason: errorsOf(reply) });
    const repository = Schema.decodeUnknownOption(
      Schema.Struct({
        repository: Schema.Record(Schema.String, Schema.Unknown),
      }),
    )(reply.data);
    const fieldsOf =
      repository._tag === "Some" ? repository.value.repository : {};
    const data = yield* Schema.decodeUnknownEffect(RefsData)({
      repository: {
        id: fieldsOf["id"],
        refs: names.map((name) => fieldsOf[name]),
      },
    }).pipe(Effect.mapError(forgeFailure));
    const values = new Map<string, Sha>();
    for (const [index, ref] of refs.entries()) {
      const target = data.repository.refs[index]?.target.oid;
      if (target !== undefined) values.set(ref, target);
    }
    return { id: data.repository.id, values };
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

/** The most refs one page of a listing returns. */
const pageSize = 100;

const RefNode = Schema.Struct({ name: Schema.String, target: Oid });

const PageInfo = Schema.Struct({
  endCursor: Schema.NullOr(Schema.String),
  hasNextPage: Schema.Boolean,
});

const RefPage = Schema.Struct({
  repository: Schema.Struct({
    refs: Schema.Struct({ nodes: Schema.Array(RefNode), pageInfo: PageInfo }),
  }),
});

/** Every ref under `prefix`, such as `refs/carry/backups/`. */
const listRefs = (options: GitHubOptions, prefix: string) =>
  Effect.gen(function* () {
    const values = new Map<string, Sha>();
    let after: Option.Option<string> = Option.none();
    for (;;) {
      const reply: typeof Reply.Type = yield* graphql(
        options,
        "query($owner: String!, $name: String!, $prefix: String!, " +
          "$first: Int!, $after: String) { repository(owner: $owner, " +
          "name: $name) { refs(refPrefix: $prefix, first: $first, " +
          "after: $after) { nodes { name target { oid } } " +
          "pageInfo { endCursor hasNextPage } } } }",
        {
          ...(Option.isSome(after) ? { after: after.value } : {}),
          first: pageSize,
          name: options.target.name,
          owner: options.target.owner,
          prefix,
        },
      );
      if (reply.errors !== undefined && reply.errors.length > 0)
        return yield* new ForgeError({ reason: errorsOf(reply) });
      const page: typeof RefPage.Type = yield* Schema.decodeUnknownEffect(
        RefPage,
      )(reply.data).pipe(Effect.mapError(forgeFailure));
      for (const node of page.repository.refs.nodes)
        values.set(`${prefix}${node.name}`, node.target.oid);
      const { endCursor, hasNextPage } = page.repository.refs.pageInfo;
      if (!hasNextPage) return values;
      if (endCursor === null)
        return yield* new ForgeError({
          reason: `GitHub returned hasNextPage without endCursor for ${prefix}`,
        });
      after = Option.some(endCursor);
    }
  });

export const github = (options: GitHubOptions) => {
  const { name, owner } = options.target;
  const serverUrl = options.serverUrl.replace(/\/+$/u, "");
  const remote = `${serverUrl}/${owner}/${name}.git`;
  const credential = tokenCredential(options.token);
  const apply = (changes: readonly RefChange[]) =>
    Effect.gen(function* () {
      if (changes.length === 0) return;
      const { id } = yield* readRefs(options, []);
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
      const after = yield* readRefs(
        options,
        changes.map(({ ref }) => ref),
      );
      const unmoved = changes.filter(
        ({ ref, to }) => after.values.get(ref) !== to,
      );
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
    list: (prefix) => listRefs(options, prefix),
    read: (refs) =>
      readRefs(options, refs).pipe(Effect.map(({ values }) => values)),
  });
};
