/*
 * The ref transaction a host should use for a fork remote: GitHub's atomic
 * transaction when the remote is on the GitHub server and a token is given,
 * otherwise the checked direct push. A host that requires atomicity fails
 * closed instead of falling back.
 */
import { Effect, Layer } from "effect";
import type { Redacted } from "effect";

import { PromotionRejected } from "@carry/engine/errors";
import { direct, RefTransaction } from "@carry/engine/transaction";
import { open, remoteUrl, tokenCredential } from "@carry/git/repository";

import { parseRemote } from "./remote";
import { github } from "./transaction";

export interface Selection {
  /** The GraphQL endpoint for the server. */
  readonly endpoint: string;
  /** A configured remote name, a URL, or a path. */
  readonly remote: string;
  readonly repository: string;
  /** Refuse the non-atomic direct push instead of falling back to it. */
  readonly requireAtomic?: boolean;
  readonly run: string;
  readonly serverUrl: string;
  readonly token?: Redacted.Redacted;
}

export const selectTransaction = (selection: Selection) =>
  Effect.gen(function* () {
    const { hostname } = yield* Effect.try({
      catch: () =>
        new PromotionRejected({
          reason: `invalid GitHub server URL: ${selection.serverUrl}`,
        }),
      try: () => new URL(selection.serverUrl),
    });
    const url = yield* remoteUrl(
      yield* open(selection.repository),
      selection.remote,
    );
    const target = parseRemote(url, hostname);
    const { token } = selection;
    if (
      selection.requireAtomic === true &&
      (target === undefined || token === undefined)
    )
      return yield* new PromotionRejected({
        reason:
          target === undefined
            ? `${url} is not a repository on ${hostname}, ` +
              "so promotion cannot be atomic"
            : "promotion needs a token to be atomic",
      });
    const service =
      target === undefined || token === undefined
        ? direct({
            remote: selection.remote,
            repository: selection.repository,
            scratch: `refs/carry/promote/remote`,
            ...(token === undefined
              ? {}
              : { credential: tokenCredential(token) }),
          })
        : github({
            endpoint: selection.endpoint,
            repository: selection.repository,
            serverUrl: selection.serverUrl,
            staging: `refs/carry/staging/${selection.run}`,
            target,
            token,
          });
    return Layer.succeed(RefTransaction, service);
  });
