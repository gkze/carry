/*
 * Shared flags and environment configuration for the `carry-dev` CLI.
 */
import process from "node:process";

import { Config, Option, Redacted } from "effect";
import { Argument, Flag } from "effect/cli";

import { findRoot, resolveCheckDirectory } from "@carry/dev/root";

export const rootFlag = Flag.String("root").pipe(
  Flag.withDescription("Repository root directory; defaults to .root search."),
  Flag.optional,
);

/** Resolve the repository root strictly (requiring a `.root` marker). */
export const requireRoot = (explicit: Option.Option<string>) =>
  Option.match(explicit, {
    onNone: () => findRoot(process.cwd()),
    onSome: (directory) => findRoot(directory),
  });

/**
 * Resolve the working directory for checks, falling back to `cwd` in disposable
 * hook fixtures that do not have a `.root` marker.
 */
export const checkDirectory = (explicit: Option.Option<string>) =>
  resolveCheckDirectory(Option.getOrUndefined(explicit), process.cwd());

export const filesArgument = Argument.String("files").pipe(
  Argument.variadic(),
  Argument.withDescription("Optional file paths or test filters."),
);

const nonEmptyEnv = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Config.map(Option.filter((value) => value.length > 0)),
  );

const nonEmptySecret = (name: string) =>
  Config.option(Config.Redacted(name)).pipe(
    Config.map(Option.filter((value) => Redacted.value(value).length > 0)),
  );

/** GitHub REST API base URL from `GITHUB_API_URL`, defaulting to github.com. */
export const githubApiUrl = Config.String("GITHUB_API_URL").pipe(
  Config.withDefault("https://api.github.com"),
  Config.map((value) =>
    value.length === 0 ? "https://api.github.com" : value,
  ),
);

/** GitHub token from `GITHUB_TOKEN`. */
export const githubToken = nonEmptySecret("GITHUB_TOKEN");

/** Npm publish token from `NPM_TOKEN` (or `NPM_CONFIG_TOKEN`). */
export const npmToken = nonEmptySecret("NPM_TOKEN");

/** Default GitHub repository slug from `GITHUB_REPOSITORY`. */
export const githubRepositoryEnv = nonEmptyEnv("GITHUB_REPOSITORY");

/** Default release tag from `GITHUB_REF_NAME`. */
export const githubRefNameEnv = nonEmptyEnv("GITHUB_REF_NAME");

/** Default commit SHA from `GITHUB_SHA`. */
export const githubShaEnv = nonEmptyEnv("GITHUB_SHA");
