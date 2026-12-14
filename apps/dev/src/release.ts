/*
 * Release subcommands: GitHub Release creation, floating major-tag update, and
 * tagged npm publish. All parameters accept flags or GitHub Actions env vars.
 */
import { Console, Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";

import { VerifyError } from "@carry/dev/errors";
import { publishNpm } from "@carry/dev/npm";
import { createGitHubRelease, updateMajorTag } from "@carry/dev/release";
import { parseReleaseTag } from "@carry/dev/release-policy";

import {
  githubApiUrl,
  githubRefNameEnv,
  githubRepositoryEnv,
  githubShaEnv,
  githubToken,
  npmToken,
  requireRoot,
  rootFlag,
} from "./options";

const requireValue = (
  flagValue: Option.Option<string>,
  envValue: Option.Option<string>,
  label: string,
) => {
  const resolved = Option.orElse(flagValue, () => envValue);
  return Option.match(resolved, {
    onNone: () =>
      Effect.fail(new VerifyError({ reason: `missing required ${label}` })),
    onSome: Effect.succeed,
  });
};

const tagFlag = Flag.String("tag").pipe(
  Flag.withDescription("Release tag (vX.Y.Z); defaults to GITHUB_REF_NAME."),
  Flag.optional,
);

const repositoryFlag = Flag.String("repository").pipe(
  Flag.withDescription("GitHub owner/name; defaults to GITHUB_REPOSITORY."),
  Flag.optional,
);

const shaFlag = Flag.String("sha").pipe(
  Flag.withDescription("Commit SHA to tag; defaults to GITHUB_SHA."),
  Flag.optional,
);

const releaseGitHubCommand = Command.make(
  "github",
  { repository: repositoryFlag, tag: tagFlag },
  (options) =>
    Effect.gen(function* () {
      const tag = yield* requireValue(
        options.tag,
        yield* githubRefNameEnv,
        "--tag or GITHUB_REF_NAME",
      );
      const repository = yield* requireValue(
        options.repository,
        yield* githubRepositoryEnv,
        "--repository or GITHUB_REPOSITORY",
      );
      const secret = yield* githubToken;
      const token = yield* Option.match(secret, {
        onNone: () =>
          Effect.fail(new VerifyError({ reason: "GITHUB_TOKEN is required" })),
        onSome: Effect.succeed,
      });
      const result = yield* createGitHubRelease({
        apiUrl: yield* githubApiUrl,
        repository,
        tag,
        token,
      });
      yield* Console.log(
        result._tag === "Created"
          ? `created GitHub release ${result.tag}`
          : `GitHub release ${result.tag} already exists`,
      );
    }),
).pipe(
  Command.withDescription(
    "Create an idempotent GitHub Release for a semver tag.",
  ),
);

const releaseMajorTagCommand = Command.make(
  "major-tag",
  { repository: repositoryFlag, sha: shaFlag, tag: tagFlag },
  (options) =>
    Effect.gen(function* () {
      const tag = yield* requireValue(
        options.tag,
        yield* githubRefNameEnv,
        "--tag or GITHUB_REF_NAME",
      );
      const repository = yield* requireValue(
        options.repository,
        yield* githubRepositoryEnv,
        "--repository or GITHUB_REPOSITORY",
      );
      const sha = yield* requireValue(
        options.sha,
        yield* githubShaEnv,
        "--sha or GITHUB_SHA",
      );
      const secret = yield* githubToken;
      const token = yield* Option.match(secret, {
        onNone: () =>
          Effect.fail(new VerifyError({ reason: "GITHUB_TOKEN is required" })),
        onSome: Effect.succeed,
      });
      const updated = yield* updateMajorTag({
        apiUrl: yield* githubApiUrl,
        repository,
        sha,
        tag,
        token,
      });
      yield* Console.log(
        `updated ${updated.major} -> ${updated.sha} (${updated.tag})`,
      );
    }),
).pipe(
  Command.withDescription(
    "Update the floating major tag (e.g. v1) via GitHub's Git Data API.",
  ),
);

const releaseNpmCommand = Command.make(
  "npm",
  {
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Run bun publish with --dry-run."),
    ),
    root: rootFlag,
    tag: tagFlag,
  },
  (options) =>
    Effect.gen(function* () {
      const root = yield* requireRoot(options.root);
      const tag = yield* requireValue(
        options.tag,
        yield* githubRefNameEnv,
        "--tag or GITHUB_REF_NAME",
      );
      const parsed = yield* parseReleaseTag(tag);
      const secret = yield* npmToken;
      yield* publishNpm(root, {
        dryRun: options.dryRun,
        ...Option.match(secret, {
          onNone: () => ({}),
          onSome: (token) => ({ token }),
        }),
        version: parsed.version,
      });
      const verb = options.dryRun ? "dry-run published" : "published";
      yield* Console.log(`${verb} @gkze/carry@${parsed.version}`);
    }),
).pipe(
  Command.withDescription(
    "Stamp, verify, and publish @gkze/carry from a release tag.",
  ),
);

export const releaseCommand = Command.make("release").pipe(
  Command.withDescription("Publish GitHub releases, major tags, and npm."),
  Command.withSubcommands([
    releaseGitHubCommand,
    releaseMajorTagCommand,
    releaseNpmCommand,
  ]),
);
