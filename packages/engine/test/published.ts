import { advanceUpstream, git, writePatch } from "@carry/testing/fixture";
import type { Repositories } from "@carry/testing/fixture";

import { harness, succeeded } from "./harness";

/** Start each scenario with its own two-patch stack. */
export const seed = async (repositories: Repositories) => {
  const upstream = await git(repositories.upstreamWork, "rev-parse", "HEAD");
  const alpha = await writePatch(repositories, {
    base: upstream,
    branch: "patches/alpha",
    files: { "a.txt": "A1\na2\na3\n" },
    id: "alpha",
  });
  await writePatch(repositories, {
    base: alpha,
    branch: "patches/beta",
    files: { "b.txt": "B1\nb2\nb3\n" },
    id: "beta",
  });
};
export const published = async (repositories: Repositories) => {
  await seed(repositories);
  const { configure, refreshed, promoteManifest } = harness(repositories);
  const config = configure();
  const { manifest } = succeeded(await refreshed(config, "initial"));
  succeeded(await promoteManifest(config, manifest));
};
export const conflict = async (repositories: Repositories) => {
  await published(repositories);
  // A new alpha revision touches a3; upstream rewrites a3 underneath it.
  const base = await git(repositories.upstreamWork, "rev-parse", "HEAD");
  await writePatch(repositories, {
    base,
    branch: "patches/alpha",
    files: { "a.txt": "A1\na2\nalpha\n" },
    id: "alpha",
  });
  await advanceUpstream(repositories, "upstream: a3", {
    "a.txt": "a1\na2\nupstream\n",
  });
};
