/* Which GitHub repository a fork remote names. */

export interface GitHubRepository {
  readonly name: string;
  readonly owner: string;
}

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
  const { name, owner } = pathPattern.exec(remotePath ?? "")?.groups ?? {};
  return owner === undefined || name === undefined
    ? undefined
    : { name, owner };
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
