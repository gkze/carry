/*
 * Forge credentials for fetches and pushes. They travel as a service, never
 * in a workflow payload, so no credential is written to the run journal.
 */
import { Context, Layer } from "effect";
import type { Redacted } from "effect";

import { tokenCredential } from "@carry/git/repository";
import type { Credential } from "@carry/git/repository";

export class Credentials extends Context.Service<
  Credentials,
  { readonly credential?: Credential }
>()("@carry/engine/Credentials") {}

/** No credentials: public remotes and local paths only. */
export const anonymous = Layer.succeed(Credentials, Credentials.of({}));

/** Credentials as a spreadable option for a Git operation. */
export const credentialOption = (credentials: Credentials["Service"]) =>
  credentials.credential === undefined
    ? {}
    : { credential: credentials.credential };

/** A forge token as HTTPS credentials for every fetch and push. */
export const fromToken = (token: Redacted.Redacted) =>
  Layer.succeed(
    Credentials,
    Credentials.of({ credential: tokenCredential(token) }),
  );
