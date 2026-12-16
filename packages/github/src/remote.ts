/* Which GitHub repository a fork remote names. */
import { Schema } from "effect";

const segment = Schema.NonEmptyString.check(
  Schema.makeFilter((value) => value !== "." && value !== ".."),
);

export const GitHubRepository = Schema.Struct({
  name: segment,
  owner: segment,
});
export type GitHubRepository = typeof GitHubRepository.Type;

const transportUrl = (...protocols: readonly string[]) =>
  Schema.URLFromString.check(
    // Keep credentials out of URLs that Git diagnostics may display.
    Schema.makeFilter(
      ({ protocol, username, password }) =>
        protocols.includes(protocol) && username === "" && password === "",
    ),
  );

export const GitHubServer = transportUrl("https:", "http:", "file:").pipe(
  Schema.check(Schema.makeFilter(({ href }) => !/[?#]/u.test(href))),
  Schema.brand("GitHubServer"),
);
export const GitHubEndpoint = transportUrl("https:", "http:");

const pathPattern = /^\/?(?<owner>[\w.-]+)\/(?<name>[\w.-]+?)(?:\.git)?\/?$/u;

/** Web remotes must match the server origin and any deployment prefix. */
const repositoryPath = (url: string, server: URL) => {
  const scp = /^[\w.-]+@(?<at>[^:/]+):(?<rest>.+)$/u.exec(url)?.groups;
  if (scp !== undefined)
    return scp["at"]?.toLowerCase() === server.hostname
      ? scp["rest"]
      : undefined;
  const parsed = URL.parse(url);
  if (parsed === null) return;
  if (parsed.hostname !== server.hostname || /[?#]/u.test(parsed.href)) return;
  if (parsed.protocol === "ssh:") return parsed.pathname;
  if (parsed.origin !== server.origin || parsed.origin === "null") return;
  const prefix = `${server.pathname.replace(/\/+$/u, "")}/`;
  return parsed.pathname.startsWith(prefix)
    ? parsed.pathname.slice(prefix.length)
    : undefined;
};

/** Match HTTP(S), SSH and SCP remotes on this GitHub server. */
export const parseRemote = (
  url: string,
  server: URL,
): GitHubRepository | undefined => {
  const groups = pathPattern.exec(repositoryPath(url, server) ?? "")?.groups;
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
