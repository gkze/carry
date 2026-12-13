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
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u),
).pipe(Schema.brand("RunId"));
export type RunId = typeof RunId.Type;

/**
 * A portable branch name: no leading dash, empty or dot-ended component, `..`,
 * or characters Git rejects in refs.
 */
export const BranchName = Schema.String.check(
  Schema.isPattern(
    /^(?![-/])(?!.*(?:\.\.|\/\/|\/\.|@\{))[A-Za-z0-9._/-]+(?<![./]|\.lock)$/u,
  ),
).pipe(Schema.brand("BranchName"));
export type BranchName = typeof BranchName.Type;

/** The full Git ref name for a branch. */
export const branchRef = (branch: BranchName) => `refs/heads/${branch}`;
