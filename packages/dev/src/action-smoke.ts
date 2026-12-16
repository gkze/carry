/*
 * Fixture setup and post-promotion verification for the composite GitHub Action
 * smoke test, replacing inline bash in `.github/workflows/check.yml`.
 */
import path from "node:path";

import { Effect, FileSystem } from "effect";

import type { CarryConfigInput } from "@carry/domain/config";

import { testEnvironment } from "./check-plan";
import { VerifyError } from "./errors";
import { captureStep, runStep } from "./process";

const gitIdentity = (name: string, email: string) => ({
  ...testEnvironment,
  GIT_AUTHOR_EMAIL: email,
  GIT_AUTHOR_NAME: name,
  GIT_COMMITTER_EMAIL: email,
  GIT_COMMITTER_NAME: name,
});

const runGit = (
  cwd: string,
  args: readonly string[],
  identity?: { readonly email: string; readonly name: string },
) =>
  runStep({
    args,
    cwd,
    env:
      identity === undefined
        ? testEnvironment
        : gitIdentity(identity.name, identity.email),
    label: `git ${args[0] ?? ""}`,
    program: "git",
  });

const captureGit = (cwd: string, args: readonly string[]) =>
  captureStep({
    args,
    cwd,
    env: testEnvironment,
    label: `git ${args[0] ?? ""}`,
    program: "git",
  }).pipe(Effect.map(({ stdout }) => stdout.trim()));

const writeFile = (file: string, content: string) =>
  FileSystem.FileSystem.use((fs) => fs.writeFileString(file, content)).pipe(
    Effect.mapError((cause) => new VerifyError({ reason: cause.message })),
  );

const makeDir = (directory: string) =>
  FileSystem.FileSystem.use((fs) =>
    fs.makeDirectory(directory, { recursive: true }),
  ).pipe(
    Effect.mapError((cause) => new VerifyError({ reason: cause.message })),
  );

/**
 * Prepare bare upstream/fork repos and a fork checkout for the Action smoke
 * test.
 */
export const setupActionSmoke = (directory: string) =>
  Effect.gen(function* () {
    const root = path.resolve(directory);
    const upstream = path.join(root, "upstream.git");
    const fork = path.join(root, "fork.git");
    const upWork = path.join(root, "up");
    const forkWork = path.join(root, "fork");
    const upstreamAuthor = { email: "upstream@example.com", name: "Upstream" };
    const forkAuthor = { email: "author@example.com", name: "Author" };

    yield* makeDir(root);
    yield* runGit(root, ["init", "--bare", "-b", "main", upstream]);
    yield* runGit(root, ["init", "--bare", "-b", "main", fork]);

    yield* runGit(root, ["clone", upstream, upWork]);
    yield* writeFile(path.join(upWork, "app.txt"), "v1\n");
    yield* runGit(upWork, ["add", "app.txt"]);
    yield* runGit(upWork, ["commit", "-m", "upstream: v1"], upstreamAuthor);
    yield* runGit(upWork, ["push", "origin", "main"]);

    yield* runGit(root, ["clone", fork, forkWork]);
    yield* makeDir(path.join(forkWork, ".carry"));
    const config = {
      fork: { branch: "carry/published", remote: "origin" },
      patches: [
        {
          branch: "carry/patches/greeting",
          id: "greeting",
          verify: [["test", "-f", "greeting.txt"]],
        },
      ],
      upstream: { branch: "main", url: upstream },
      verify: [
        ["test", "-f", "app.txt"],
        ["test", "-f", "greeting.txt"],
      ],
      version: 1,
    } satisfies CarryConfigInput;
    yield* writeFile(
      path.join(forkWork, ".carry/config.json"),
      `${JSON.stringify(config, undefined, 2)}\n`,
    );
    yield* runGit(forkWork, ["add", ".carry/config.json"]);
    yield* runGit(
      forkWork,
      ["commit", "-m", "control: configure carry"],
      forkAuthor,
    );
    yield* runGit(forkWork, ["push", "origin", "main"]);

    yield* runGit(forkWork, [
      "fetch",
      upstream,
      "main:refs/heads/carry/patches/greeting",
    ]);
    yield* runGit(forkWork, ["checkout", "carry/patches/greeting"]);
    yield* writeFile(path.join(forkWork, "greeting.txt"), "hello\n");
    yield* runGit(forkWork, ["add", "greeting.txt"]);
    yield* runGit(
      forkWork,
      ["commit", "-m", "feat: add greeting\n\nPatch-Id: greeting"],
      forkAuthor,
    );
    yield* runGit(forkWork, ["push", "origin", "carry/patches/greeting"]);
    yield* runGit(forkWork, ["checkout", "main"]);

    yield* writeFile(path.join(upWork, "app.txt"), "v1\nv2\n");
    yield* runGit(upWork, ["add", "app.txt"]);
    yield* runGit(upWork, ["commit", "-m", "upstream: v2"], upstreamAuthor);
    yield* runGit(upWork, ["push", "origin", "main"]);

    return { fork: forkWork, root, state: path.join(root, "state") };
  });

export interface VerifyActionSmokeOptions {
  readonly candidate: string;
  readonly directory: string;
  readonly guarantee: string;
  readonly promotion: string;
}

/** Assert the composite Action promoted the expected candidate stack. */
export const verifyActionSmoke = (options: VerifyActionSmokeOptions) =>
  Effect.gen(function* () {
    if (options.promotion !== "Promoted")
      return yield* new VerifyError({
        reason: `expected promotion "Promoted", got "${options.promotion}"`,
      });
    if (options.guarantee !== "checked")
      return yield* new VerifyError({
        reason: `expected guarantee "checked", got "${options.guarantee}"`,
      });
    const forkWork = path.join(path.resolve(options.directory), "fork");
    yield* runGit(forkWork, ["fetch", "origin", "carry/published"]);
    const published = yield* captureGit(forkWork, ["rev-parse", "FETCH_HEAD"]);
    if (published !== options.candidate)
      return yield* new VerifyError({
        reason:
          `expected carry/published at ${options.candidate}, ` +
          `got ${published}`,
      });
    return published;
  });
