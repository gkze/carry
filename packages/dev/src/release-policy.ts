/*
 * Pure release-tag and GitHub repository-slug parsing for Carry's release
 * workflows.
 */
import { Effect } from "effect";

import { InvalidReleaseTag, InvalidSlug } from "./errors";

/** A validated semver release tag and its derived npm version and major tag. */
export interface ReleaseTag {
  readonly major: string;
  readonly tag: string;
  readonly version: string;
}

/** A validated GitHub `owner/name` repository pair. */
export interface RepositorySlug {
  readonly name: string;
  readonly owner: string;
}

const semverTag =
  /^v(?<major>0|[1-9]\d*)\.(?<minor>0|[1-9]\d*)\.(?<patch>0|[1-9]\d*)$/u;
export const isReleaseVersion = (version: string) =>
  semverTag.test(`v${version}`);
const repositoryPattern =
  /^(?<owner>[A-Za-z0-9_.-]+)\/(?<name>[A-Za-z0-9_.-]+)$/u;

/** Parse a `vX.Y.Z` tag into its npm version (`X.Y.Z`) and major tag (`vX`). */
export const parseReleaseTag = (
  tag: string,
): Effect.Effect<ReleaseTag, InvalidReleaseTag> => {
  const match = semverTag.exec(tag);
  const major = match?.groups?.["major"];
  const minor = match?.groups?.["minor"];
  const patch = match?.groups?.["patch"];
  if (major === undefined || minor === undefined || patch === undefined)
    return Effect.fail(new InvalidReleaseTag({ tag }));
  return Effect.succeed({
    major: `v${major}`,
    tag,
    version: `${major}.${minor}.${patch}`,
  });
};

/** Parse a GitHub `owner/name` slug. */
export const parseRepositorySlug = (
  slug: string,
): Effect.Effect<RepositorySlug, InvalidSlug> => {
  const match = repositoryPattern.exec(slug);
  const owner = match?.groups?.["owner"];
  const name = match?.groups?.["name"];
  if (owner === undefined || name === undefined)
    return Effect.fail(new InvalidSlug({ slug }));
  return Effect.succeed({ name, owner });
};

/** Strip trailing slashes from a GitHub API base URL. */
export const normalizeApiUrl = (apiUrl: string) => apiUrl.replace(/\/+$/u, "");
