/*
 * Classifies statically known relative paths that climb to a repository root.
 * With a known base directory and repository, a climb is reported when it
 * reaches the repository root or leaves it; component-local climbs remain
 * valid. Without both, only pure ancestor paths and `.root` lookups are
 * reported.
 * Example: from `/repo/packages/a/src/x.ts`, `../` is component-local while
 * `../../../` reaches `/repo`.
 */

import type { ESTree } from "@oxlint/plugins";

import { climbReachesRoot } from "#src/rules/repository-boundary";
import type { TraversalLocation } from "#src/rules/repository-boundary";

const lastItemIndex = -1;

const absolutePathPattern = /^(?:[/\\]|[A-Za-z]:[/\\])/u;
const encodedPathSeparatorPattern = /%(?:2f|5c)/iu;
const repositoryRootMarker = ".root";

export type PathFlavor = "platform" | "posix" | "win32";
type PathMethodName = "join" | "resolve";

export interface PathOperation {
  readonly flavor: PathFlavor;
  readonly methodName: PathMethodName;
}

interface TraversalInspection {
  readonly location: TraversalLocation;
  readonly operation: PathOperation | "url";
  readonly startsAtFirstArgument: boolean;
}

const pathModuleFlavors: ReadonlyMap<string, PathFlavor> = new Map([
  ["node:path", "platform"],
  ["node:path/posix", "posix"],
  ["node:path/win32", "win32"],
  ["path", "platform"],
  ["path/posix", "posix"],
  ["path/win32", "win32"],
]);

export const getPathModuleFlavor = (
  moduleSpecifier: string,
): PathFlavor | undefined => pathModuleFlavors.get(moduleSpecifier);

export const getPathMethodName = (name: string): PathMethodName | undefined =>
  name === "join" || name === "resolve" ? name : undefined;

const normalizeStaticPathSegments = (
  staticPaths: readonly string[],
  flavor: PathFlavor,
): readonly string[] => {
  const normalizedSegments: string[] = [];
  const separatorPattern = flavor === "posix" ? /\/+/u : /[/\\]+/u;

  for (const staticPath of staticPaths)
    for (const segment of staticPath.split(separatorPattern))
      if (segment !== "" && segment !== ".")
        if (segment === "..") {
          const lastSegment = normalizedSegments.at(lastItemIndex);
          if (lastSegment !== undefined && lastSegment !== "..")
            normalizedSegments.pop();
          else normalizedSegments.push(segment);
        } else normalizedSegments.push(segment);

  return normalizedSegments;
};

const normalizeStaticUrlPath = (staticPath: string): string => {
  const suffixIndex = staticPath.search(/[?#]/u);
  const pathname =
    suffixIndex === lastItemIndex
      ? staticPath
      : staticPath.slice(0, suffixIndex);
  if (encodedPathSeparatorPattern.test(pathname)) return pathname;

  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
};

const resolvesAbsolute = (
  staticPaths: readonly string[],
  { operation, startsAtFirstArgument }: TraversalInspection,
): boolean => {
  const isAbsolute = (staticPath: string): boolean =>
    operation !== "url" && operation.flavor === "posix"
      ? staticPath.startsWith("/")
      : absolutePathPattern.test(staticPath);
  if (operation !== "url" && operation.methodName === "join")
    return startsAtFirstArgument && isAbsolute(staticPaths[0] ?? "");
  return staticPaths.some((staticPath) => isAbsolute(staticPath));
};

export const isHardcodedRootTraversal = (
  staticPaths: readonly string[],
  inspection: TraversalInspection,
): boolean => {
  const { location, operation } = inspection;
  const normalizedStaticPaths =
    operation === "url"
      ? staticPaths.map((staticPath) => normalizeStaticUrlPath(staticPath))
      : staticPaths;
  if (
    normalizedStaticPaths.length === 0 ||
    resolvesAbsolute(normalizedStaticPaths, inspection)
  )
    return false;

  const normalizedSegments = normalizeStaticPathSegments(
    normalizedStaticPaths,
    operation === "url" ? "platform" : operation.flavor,
  );
  let parentCount = 0;
  while (normalizedSegments[parentCount] === "..") parentCount += 1;

  if (parentCount === 0) return false;
  if (normalizedSegments.at(lastItemIndex) === repositoryRootMarker)
    return true;
  return location.directory === undefined || location.root === undefined
    ? parentCount === normalizedSegments.length
    : climbReachesRoot(location.directory, parentCount, location.root);
};

interface StaticArgumentSuffix {
  readonly paths: readonly string[];
  readonly startIndex: number;
}

export const getStaticArgumentSuffix = (
  arguments_: readonly ESTree.Argument[],
  resolvePath: (expression: ESTree.Expression) => string | undefined,
): StaticArgumentSuffix => {
  const staticPaths: string[] = [];

  for (let index = arguments_.length - 1; index >= 0; index -= 1) {
    const argument = arguments_[index];
    if (argument === undefined || argument.type === "SpreadElement") break;

    const staticPath = resolvePath(argument);
    if (staticPath === undefined) break;
    staticPaths.unshift(staticPath);
  }

  return {
    paths: staticPaths,
    startIndex: arguments_.length - staticPaths.length,
  };
};
