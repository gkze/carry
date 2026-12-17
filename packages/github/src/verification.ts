import { parseRemote } from "./remote";

interface Scope {
  readonly fork: string;
  readonly push?: string;
  readonly upstream: string;
  readonly target: string;
}
interface Identity {
  readonly login: string;
  readonly nameWithOwner: string;
  readonly isFork: boolean;
  readonly isPrivate: boolean;
}

/** A PAT or third-party app would let a staging push trigger unrelated CI. */
export const isolated = (scope: Scope, identity: Identity) => {
  const target = scope.target.toLowerCase();
  return (
    identity.login === "github-actions[bot]" &&
    identity.isPrivate &&
    !identity.isFork &&
    identity.nameWithOwner.toLowerCase() === target &&
    [scope.fork, scope.push ?? scope.fork, scope.upstream].every((url) => {
      const repo = parseRemote(url, new URL("https://github.com"));
      return (
        repo !== undefined &&
        `${repo.owner}/${repo.name}`.toLowerCase() !== target
      );
    })
  );
};

export const stageDecision = (commit: string, current?: string) => {
  if (current === undefined) return "create";
  return current === commit ? "reuse" : "refuse";
};

const badRequest = 400;
const unauthorized = 401;
const forbidden = 403;
const notFound = 404;
const notAllowed = 405;
const invalidInput = 422;
const rejected = new Set([
  badRequest,
  unauthorized,
  forbidden,
  notFound,
  notAllowed,
  invalidInput,
]);
export const definitiveRejection = (status: number) => rejected.has(status);
