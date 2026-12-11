/*
 * Locates the repository that contains a linted file by the `.root` marker
 * at Carry's repository root. Lint visitors are synchronous, so
 * discovery uses synchronous stats and caches each directory's answer for the
 * lint process.
 * Example: `/repo/packages/a/src/x.ts` belongs to `/repo` when `/repo/.root`
 * is a file.
 */

import fs from "node:fs";
import path from "node:path";

/**
 * The linted file's directory as the traversal base, and the repository that
 * contains it. Either is absent when it cannot be established statically.
 */
export interface TraversalLocation {
  readonly directory: string | undefined;
  readonly root: string | undefined;
}

const repositoryRootMarker = ".root";
const repositoryRoots = new Map<string, string | undefined>();

/**
 * Return the nearest ancestor directory whose `.root` entry is a file. A
 * non-file marker or no marker before the filesystem root leaves the boundary
 * unknown.
 */
export const findRepositoryRoot = (directory: string): string | undefined => {
  if (repositoryRoots.has(directory)) return repositoryRoots.get(directory);

  const marker = fs.statSync(path.join(directory, repositoryRootMarker), {
    throwIfNoEntry: false,
  });
  const parent = path.dirname(directory);
  let root: string | undefined = undefined;
  if (marker !== undefined) root = marker.isFile() ? directory : undefined;
  else if (parent !== directory) root = findRepositoryRoot(parent);
  repositoryRoots.set(directory, root);
  return root;
};

/**
 * True when climbing `parentCount` directories from `directory` reaches `root`
 * or leaves it. The climb is lexical, matching URL and path resolution.
 */
export const climbReachesRoot = (
  directory: string,
  parentCount: number,
  root: string,
): boolean => {
  let apex = directory;
  for (let climbed = 0; climbed < parentCount; climbed += 1)
    apex = path.dirname(apex);
  const relative = path.relative(root, apex);
  return (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  );
};

/**
 * Locate a linted file lazily; only files with a traversal candidate stat the
 * filesystem.
 */
export const createTraversalLocator = (
  filename: string,
): ((baseIsFileDirectory: boolean) => TraversalLocation) => {
  const directory = path.dirname(filename);
  let root: string | undefined = undefined;
  let rootIsKnown = false;
  return (baseIsFileDirectory) => {
    if (!rootIsKnown) {
      root = findRepositoryRoot(directory);
      rootIsKnown = true;
    }
    return { directory: baseIsFileDirectory ? directory : undefined, root };
  };
};
