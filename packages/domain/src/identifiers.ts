/*
 * Identities that cross process, storage, and Git boundaries. Each is branded
 * so a value decoded once at a trust boundary cannot be confused with another
 * string downstream.
 */
import { Schema } from "effect";

/** A full lowercase SHA-1 object name; abbreviations and revisions are not. */
export const Sha = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{40}$/u),
).pipe(Schema.brand("Sha"));
export type Sha = typeof Sha.Type;

/** SHA-256 of the configuration policy recorded in a run and its manifest. */
export const ConfigDigest = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{64}$/u),
).pipe(Schema.brand("ConfigDigest"));
export type ConfigDigest = typeof ConfigDigest.Type;

/** A patch's stable identity, also written to its `Patch-Id` trailer. */
export const PatchId = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]*$/u),
).pipe(Schema.brand("PatchId"));
export type PatchId = typeof PatchId.Type;

/**
 * One refresh attempt. It keys the durable workflow, so reusing a run resumes
 * that attempt instead of starting another.
 */
export const RunId = Schema.String.check(
  Schema.isPattern(/^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]*(?<!\.|\.lock)$/u),
).pipe(Schema.brand("RunId"));
export type RunId = typeof RunId.Type;

/**
 * A portable branch name: no leading dash, empty or dot-ended component, `..`,
 * or characters Git rejects in refs.
 */
export const BranchName = Schema.String.check(
  Schema.isPattern(
    new RegExp(
      String.raw`^(?![-./])(?!.*(?:\.\.|\/\/|\/\.|\.\/|\.lock\/))` +
        String.raw`[A-Za-z0-9._/-]+(?<![./]|\.lock)$`,
      "u",
    ),
  ),
).pipe(Schema.brand("BranchName"));
export type BranchName = typeof BranchName.Type;

/** The full Git ref name for a branch. */
export const branchRef = (branch: BranchName) => `refs/heads/${branch}`;

/** The remote review branch where a gated adaptation waits. */
export const reviewRef = (patch: PatchId) => `refs/heads/carry/review/${patch}`;

/** The remote base branch for a review branch's pull request. */
export const reviewBaseRef = (patch: PatchId) =>
  `refs/heads/carry/review-base/${patch}`;

/** No publication, patch or review ref can occupy another's namespace. */
export const distinctForkRefs = Schema.makeFilter<{
  readonly fork: { readonly branch: BranchName };
  readonly patches: readonly {
    readonly branch: BranchName;
    readonly id: PatchId;
  }[];
}>(({ fork, patches }) => {
  const names = [
    branchRef(fork.branch),
    ...patches.flatMap((patch) => [
      branchRef(patch.branch),
      reviewRef(patch.id),
      reviewBaseRef(patch.id),
    ]),
  ];
  const destinations = new Set(names);
  if (destinations.size !== names.length)
    return "published, patch and review branches must be distinct";
  const shadowed = names.find((name) =>
    name
      .split("/")
      .some((_, index, parts) =>
        destinations.has(parts.slice(0, index).join("/")),
      ),
  );
  return shadowed === undefined
    ? undefined
    : `another fork branch shadows ${shadowed}`;
});
