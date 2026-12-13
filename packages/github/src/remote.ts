/* Which GitHub repository a fork remote names. */
import { Schema } from "effect";

export const GitHubRepository = Schema.Struct({
  name: Schema.NonEmptyString,
  owner: Schema.NonEmptyString,
});
export type GitHubRepository = typeof GitHubRepository.Type;

const transportUrl = (...protocols: readonly string[]) =>
  Schema.URLFromString.check(
    Schema.makeFilter(({ protocol }) => protocols.includes(protocol)),
  );

export const GitHubServer = transportUrl("https:", "http:", "file:").pipe(
  Schema.check(Schema.makeFilter(({ href }) => !/[?#]/u.test(href))),
  Schema.brand("GitHubServer"),
);
export const GitHubEndpoint = transportUrl("https:", "http:");

const pathPattern = /^\/?(?<owner>[\w.-]+)\/(?<name>[\w.-]+?)(?:\.git)?\/?$/u;

/**
 * The owner and name in an HTTPS or SCP-style SSH URL on `host`, or `undefined`
 * when the URL is on another host or not a repository path.
 */
export const parseRemote = (
  url: string,
  host: string,
): GitHubRepository | undefined => {
  const scp = /^[\w.-]+@(?<at>[^:/]+):(?<rest>.+)$/u.exec(url)?.groups;
  const parsed =
    scp === undefined && URL.canParse(url) ? new URL(url) : undefined;
  const remoteHost = scp?.["at"] ?? parsed?.hostname;
  const remotePath = scp?.["rest"] ?? parsed?.pathname;
  if (remoteHost?.toLowerCase() !== host.toLowerCase()) return undefined;
  const groups = pathPattern.exec(remotePath ?? "")?.groups;
  return Schema.is(GitHubRepository)(groups) ? { ...groups } : undefined;
};

const forgeErrorTypes = new Set([
  "FORBIDDEN",
  "INTERNAL",
  "RATE_LIMITED",
  "SERVICE_UNAVAILABLE",
]);

const forgeErrorPattern = new RegExp(
  [
    "rate limit",
    "abuse",
    "forbidden",
    "unauthorized",
    "bad credentials",
    "timed out",
    "unavailable",
    "something went wrong",
  ].join("|"),
  "iu",
);

/**
 * Whether GraphQL errors represent a forge, auth, or transient server failure
 * rather than a deterministic ref-lease rejection.
 */
export const isForgeReplyError = (
  errors: readonly { readonly message: string; readonly type?: string }[],
) =>
  errors.some(
    (error) =>
      (error.type !== undefined && forgeErrorTypes.has(error.type)) ||
      forgeErrorPattern.test(error.message),
  );
