/*
 * GitHub Release creation and floating major-tag updates over GitHub's REST
 * API, with injectable transport for testing and zero shell or `gh` usage.
 */
import { Clock, Effect, Redacted, Schema } from "effect";

import { ReleaseApiError } from "./errors";
import {
  normalizeApiUrl,
  parseReleaseTag,
  parseRepositorySlug,
} from "./release-policy";

const httpNotFound = 404;
const httpUnprocessable = 422;
const botName = "github-actions[bot]";
const botEmail = "41898282+github-actions[bot]@users.noreply.github.com";

export interface RestRequest {
  readonly body?: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly method: "GET" | "PATCH" | "POST";
  readonly signal?: AbortSignal;
}

export interface RestResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly text: () => Promise<string>;
}

/** Injectable subset of `fetch` for tests. */
export type SendRest = (
  url: string,
  request: RestRequest,
) => Promise<RestResponse>;

const TagObjectReply = Schema.Struct({ sha: Schema.String });

const defaultHeaders = (token: Redacted.Redacted) => ({
  accept: "application/vnd.github+json",
  authorization: `Bearer ${Redacted.value(token)}`,
  "content-type": "application/json",
  "user-agent": "carry-dev",
  "x-github-api-version": "2022-11-28",
});

type ReleaseRequest =
  | { readonly body?: never; readonly method: "GET" }
  | {
      readonly body: { readonly force: true; readonly sha: string };
      readonly method: "PATCH";
    }
  | {
      readonly body:
        | {
            readonly generate_release_notes: true;
            readonly name: string;
            readonly tag_name: string;
          }
        | { readonly ref: `refs/tags/${string}`; readonly sha: string }
        | {
            readonly message: string;
            readonly object: string;
            readonly tag: string;
            readonly tagger: {
              readonly date: string;
              readonly email: string;
              readonly name: string;
            };
            readonly type: "commit";
          };
      readonly method: "POST";
    };

const requestJson = (
  options: ReleaseRequest & {
    readonly send?: SendRest;
    readonly token: Redacted.Redacted;
    readonly url: string;
  },
) => {
  const send: SendRest =
    options.send ?? ((url, request) => fetch(url, request));
  return Effect.tryPromise({
    catch: (cause) =>
      new ReleaseApiError({
        reason: cause instanceof Error ? cause.message : String(cause),
      }),
    try: async (signal) => {
      const response = await send(options.url, {
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
        headers: defaultHeaders(options.token),
        method: options.method,
        signal,
      });
      const text = await response.text();
      return { ok: response.ok, status: response.status, text };
    },
  });
};

export interface CreateGitHubReleaseOptions {
  readonly apiUrl: string;
  readonly repository: string;
  readonly send?: SendRest;
  readonly tag: string;
  readonly token: Redacted.Redacted;
}

const reasonOr = (text: string, fallback: string) =>
  text.length > 0 ? text : fallback;

/**
 * Ensure a GitHub Release exists for `tag`, creating it with generated notes
 * when absent and returning `"AlreadyExists"` when already published.
 */
export const createGitHubRelease = (options: CreateGitHubReleaseOptions) =>
  Effect.gen(function* () {
    const release = yield* parseReleaseTag(options.tag);
    const { name, owner } = yield* parseRepositorySlug(options.repository);
    const base = normalizeApiUrl(options.apiUrl);
    const tagParam = encodeURIComponent(release.tag);
    const existing = yield* requestJson({
      method: "GET",
      ...(options.send === undefined ? {} : { send: options.send }),
      token: options.token,
      url: `${base}/repos/${owner}/${name}/releases/tags/${tagParam}`,
    });
    if (existing.ok)
      return { _tag: "AlreadyExists", tag: release.tag } as const;
    if (existing.status !== httpNotFound)
      return yield* new ReleaseApiError({
        reason: reasonOr(existing.text, "failed to inspect existing release"),
        status: existing.status,
      });
    const created = yield* requestJson({
      body: {
        generate_release_notes: true,
        name: release.tag,
        tag_name: release.tag,
      },
      method: "POST",
      ...(options.send === undefined ? {} : { send: options.send }),
      token: options.token,
      url: `${base}/repos/${owner}/${name}/releases`,
    });
    if (!created.ok)
      return yield* new ReleaseApiError({
        reason: reasonOr(created.text, "failed to create release"),
        status: created.status,
      });
    return { _tag: "Created", tag: release.tag } as const;
  });

export interface UpdateMajorTagOptions {
  readonly apiUrl: string;
  readonly repository: string;
  readonly send?: SendRest;
  readonly sha: string;
  readonly tag: string;
  readonly token: Redacted.Redacted;
}

/**
 * Create an annotated tag object for the floating major tag (e.g. `v1`) and
 * move `refs/tags/<major>` to point at it over GitHub's Git Data REST API.
 */
export const updateMajorTag = (options: UpdateMajorTagOptions) =>
  Effect.gen(function* () {
    const release = yield* parseReleaseTag(options.tag);
    const { name, owner } = yield* parseRepositorySlug(options.repository);
    const base = normalizeApiUrl(options.apiUrl);
    const nowMillis = yield* Clock.currentTimeMillis;
    const tagDate = new Date(nowMillis).toISOString();
    const tagResponse = yield* requestJson({
      body: {
        message: `Release ${release.tag}`,
        object: options.sha,
        tag: release.major,
        tagger: { date: tagDate, email: botEmail, name: botName },
        type: "commit",
      },
      method: "POST",
      ...(options.send === undefined ? {} : { send: options.send }),
      token: options.token,
      url: `${base}/repos/${owner}/${name}/git/tags`,
    });
    if (!tagResponse.ok)
      return yield* new ReleaseApiError({
        reason: reasonOr(
          tagResponse.text,
          "failed to create annotated tag object",
        ),
        status: tagResponse.status,
      });
    const parsedTag = yield* Effect.try({
      catch: (cause) =>
        new ReleaseApiError({
          reason: cause instanceof Error ? cause.message : String(cause),
        }),
      try: (): unknown => JSON.parse(tagResponse.text),
    }).pipe(
      Effect.flatMap((json) =>
        Schema.decodeUnknownEffect(TagObjectReply)(json).pipe(
          Effect.mapError(
            (cause) => new ReleaseApiError({ reason: cause.message }),
          ),
        ),
      ),
    );
    const majorParam = encodeURIComponent(release.major);
    const refUrl = `${base}/repos/${owner}/${name}/git/refs/tags/${majorParam}`;
    const updated = yield* requestJson({
      body: { force: true, sha: parsedTag.sha },
      method: "PATCH",
      ...(options.send === undefined ? {} : { send: options.send }),
      token: options.token,
      url: refUrl,
    });
    if (updated.ok)
      return {
        major: release.major,
        sha: parsedTag.sha,
        tag: release.tag,
      } as const;
    if (updated.status !== httpNotFound && updated.status !== httpUnprocessable)
      return yield* new ReleaseApiError({
        reason: reasonOr(updated.text, "failed to update major tag ref"),
        status: updated.status,
      });
    const created = yield* requestJson({
      body: { ref: `refs/tags/${release.major}`, sha: parsedTag.sha },
      method: "POST",
      ...(options.send === undefined ? {} : { send: options.send }),
      token: options.token,
      url: `${base}/repos/${owner}/${name}/git/refs`,
    });
    if (!created.ok)
      return yield* new ReleaseApiError({
        reason: reasonOr(created.text, "failed to create major tag ref"),
        status: created.status,
      });
    return {
      major: release.major,
      sha: parsedTag.sha,
      tag: release.tag,
    } as const;
  });
