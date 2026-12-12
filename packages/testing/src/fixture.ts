/*
 * Real Git repositories for engine tests: a bare upstream, a bare fork, and a
 * working checkout of the fork that Carry operates in.
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

/* Node supplies a custom promisify overload; its callback returns a handle. */
// oxlint-disable-next-line typescript/strict-void-return
const run = promisify(execFile);

const environment = {
  ...process.env,
  GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
  GIT_AUTHOR_EMAIL: "author@example.com",
  GIT_AUTHOR_NAME: "Author",
  GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
  GIT_COMMITTER_EMAIL: "author@example.com",
  GIT_COMMITTER_NAME: "Author",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

export const git = async (cwd: string, ...args: string[]) =>
  (await run("git", args, { cwd, env: environment })).stdout.trim();

export interface Repositories {
  readonly checkout: string;
  readonly fork: string;
  readonly root: string;
  readonly upstream: string;
  /** A working clone of upstream used to author upstream commits. */
  readonly upstreamWork: string;
}

const writeFiles = async (
  directory: string,
  files: Readonly<Record<string, string>>,
) => {
  await Promise.all(
    Object.entries(files).map(([name, text]) =>
      fs.writeFile(path.join(directory, name), text),
    ),
  );
};

/** Commit `files` in `cwd` with `message` and return the new commit. */
export const commit = async (
  cwd: string,
  message: string,
  files: Readonly<Record<string, string>>,
) => {
  await writeFiles(cwd, files);
  await git(cwd, "add", "--all");
  await git(cwd, "commit", "--quiet", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
};

/** Push a new upstream commit changing `files`. */
export const advanceUpstream = async (
  repositories: Repositories,
  message: string,
  files: Readonly<Record<string, string>>,
) => {
  const sha = await commit(repositories.upstreamWork, message, files);
  await git(repositories.upstreamWork, "push", "--quiet", "origin", "main");
  return sha;
};

/**
 * Write a patch branch: `base` plus one commit changing `files` with the
 * patch's trailer, pushed to the fork.
 */
export const writePatch = async (
  repositories: Repositories,
  options: {
    readonly base: string;
    readonly branch: string;
    readonly files: Readonly<Record<string, string>>;
    readonly id: string;
  },
) => {
  const { checkout } = repositories;
  /* The base may be an upstream commit the checkout has not fetched yet. */
  await git(checkout, "fetch", "--quiet", repositories.upstream, "main");
  await git(checkout, "checkout", "--quiet", "--detach", options.base);
  const sha = await commit(
    checkout,
    `${options.id}: change\n\nPatch-Id: ${options.id}`,
    options.files,
  );
  await git(
    checkout,
    "push",
    "--quiet",
    "--force",
    "origin",
    `${sha}:refs/heads/${options.branch}`,
  );
  return sha;
};

export const createRepositories = async (): Promise<Repositories> => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "carry engine "));
  const upstream = path.join(root, "upstream.git");
  const fork = path.join(root, "fork.git");
  const upstreamWork = path.join(root, "upstream-work");
  const checkout = path.join(root, "checkout");
  await git(root, "init", "--quiet", "--bare", "-b", "main", upstream);
  await git(root, "init", "--quiet", "--bare", "-b", "main", fork);
  await git(root, "clone", "--quiet", upstream, upstreamWork);
  await git(upstreamWork, "checkout", "--quiet", "-b", "main");
  await commit(upstreamWork, "upstream: initial", {
    "a.txt": "a1\na2\na3\n",
    "b.txt": "b1\nb2\nb3\n",
  });
  await git(upstreamWork, "push", "--quiet", "origin", "main");
  await git(root, "clone", "--quiet", fork, checkout);
  await git(checkout, "fetch", "--quiet", upstream, "main");
  return { checkout, fork, root, upstream, upstreamWork };
};

export const removeRepositories = async ({ root }: Repositories) => {
  await fs.rm(root, { force: true, recursive: true });
};

/** A test owns its refs, checkout and journal, including on failure. */
export const repositoryTest = (
  name: string,
  body: (repositories: Repositories) => Promise<void>,
) =>
  test(name, async () => {
    const repositories = await createRepositories();
    try {
      await body(repositories);
    } finally {
      await removeRepositories(repositories);
    }
  });
