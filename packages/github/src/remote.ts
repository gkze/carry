/* Which GitHub repository a fork remote names. */
import { Schema } from "effect";

export const GitHubRepository = Schema.Struct({
  name: Schema.NonEmptyString,
  owner: Schema.NonEmptyString,
});
export type GitHubRepository = typeof GitHubRepository.Type;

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
  if (remoteHost !== host) return undefined;
  const { name, owner } = pathPattern.exec(remotePath ?? "")?.groups ?? {};
  return owner === undefined || name === undefined
    ? undefined
    : { name, owner };
};
