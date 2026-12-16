/** Resolve the unit import graph before Oxlint applies its purity rules. */
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

import { scanRuntimeImports } from "#test-policy-imports";

interface WorkspaceEntry {
  readonly directory: string;
  readonly exports: Record<string, unknown>;
}

const trusted = new Set([
  "@babel/parser",
  "@babel/types",
  "effect",
  "effect/testing",
  "node:assert/strict",
  "node:crypto",
  "node:test",
]);
const workflows = new Set([
  "program.ts",
  "runtime.ts",
  "refresh.ts",
  "refresh-run.ts",
]);
const testFilePattern = /(?:\.|_)(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/u;
const skippedDirectories = new Set(["dist", "node_modules"]);
const sourceSuffixes = [
  "",
  ...".ts .tsx .mts .cts .js .jsx .mjs .cjs".split(" "),
  ..."/index.ts /index.tsx /index.mts /index.cts".split(" "),
];
const jsonCommentOrString = /"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//gu;
const scopedParts = 2;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isFile = (filePath: string): boolean => {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
};

const readJsonRecord = (
  filePath: string,
): Record<string, unknown> | undefined => {
  if (!isFile(filePath)) return undefined;
  const cleaned = readFileSync(filePath, "utf8").replaceAll(
    jsonCommentOrString,
    (match) => (match.startsWith('"') ? match : ""),
  );
  const parsed: unknown = JSON.parse(cleaned);
  return isRecord(parsed) ? parsed : undefined;
};

const resolveFile = (candidate: string): string | undefined => {
  for (const suffix of sourceSuffixes) {
    const target = `${candidate}${suffix}`;
    if (isFile(target)) return target;
  }
  return undefined;
};

const extractTargets = (value: unknown): readonly string[] => {
  if (typeof value === "string") return [value];
  if (Array.isArray(value))
    return value.flatMap((entry) => extractTargets(entry));
  if (isRecord(value))
    for (const key of ["import", "bun", "node", "default"])
      if (Object.hasOwn(value, key)) return extractTargets(value[key]);
  return [];
};

const matchMapping = (
  key: string,
  mapping: Readonly<Record<string, unknown>>,
): readonly string[] => {
  if (Object.hasOwn(mapping, key)) return extractTargets(mapping[key]);
  for (const [pattern, target] of Object.entries(mapping)) {
    const star = pattern.indexOf("*");
    if (star !== -1) {
      const prefix = pattern.slice(0, star);
      const suffix = pattern.slice(star + 1);
      if (
        key.startsWith(prefix) &&
        key.endsWith(suffix) &&
        key.length >= prefix.length + suffix.length
      ) {
        const captured = key.slice(prefix.length, key.length - suffix.length);
        return extractTargets(target).map((entry) =>
          entry.replace("*", captured),
        );
      }
    }
  }
  return [];
};

const readEntries = (directory: string): readonly string[] => {
  try {
    return readdirSync(directory);
  } catch {
    return [];
  }
};

const resolveFirst = (
  baseDir: string,
  targets: readonly string[],
): string | undefined => {
  for (const target of targets) {
    const resolved = resolveFile(path.resolve(baseDir, target));
    if (resolved !== undefined) return resolved;
  }
  return undefined;
};

const createResolver = (root: string) => {
  const manifests = new Map<string, Record<string, unknown> | undefined>();
  const readManifest = (directory: string) => {
    if (!manifests.has(directory))
      manifests.set(
        directory,
        readJsonRecord(path.join(directory, "package.json")),
      );
    return manifests.get(directory);
  };
  const compilerOptions = readJsonRecord(path.join(root, "tsconfig.json"))?.[
    "compilerOptions"
  ];
  const tsPaths =
    isRecord(compilerOptions) && isRecord(compilerOptions["paths"])
      ? compilerOptions["paths"]
      : undefined;
  const workspaces = new Map<string, WorkspaceEntry>();
  for (const group of ["apps", "packages"])
    for (const entry of readEntries(path.join(root, group))) {
      const directory = path.join(root, group, entry);
      const manifest = readManifest(directory);
      if (
        typeof manifest?.["name"] === "string" &&
        isRecord(manifest["exports"])
      )
        workspaces.set(manifest["name"], {
          directory,
          exports: manifest["exports"],
        });
    }

  const resolveSubpath = (
    specifier: string,
    fromDirectory: string,
  ): string | undefined => {
    let current = fromDirectory;
    while (current.startsWith(root)) {
      const importsField = readManifest(current)?.["imports"];
      if (isRecord(importsField))
        return resolveFirst(current, matchMapping(specifier, importsField));
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    return undefined;
  };

  const resolvePackage = (specifier: string): string | undefined => {
    if (tsPaths !== undefined) {
      const fromPaths = resolveFirst(root, matchMapping(specifier, tsPaths));
      if (fromPaths !== undefined) return fromPaths;
    }
    const parts = specifier.split("/");
    const packageName =
      specifier.startsWith("@") && parts.length >= scopedParts
        ? `${parts[0]}/${parts[1]}`
        : (parts[0] ?? specifier);
    const rest = specifier.slice(packageName.length);
    const workspace = workspaces.get(packageName);
    return workspace === undefined
      ? undefined
      : resolveFirst(
          workspace.directory,
          matchMapping(rest.length === 0 ? "." : `.${rest}`, workspace.exports),
        );
  };

  const resolveTarget = (specifier: string, fromDirectory: string) => {
    if (specifier.startsWith("."))
      return resolveFile(path.resolve(fromDirectory, specifier));
    return specifier.startsWith("#")
      ? resolveSubpath(specifier, fromDirectory)
      : resolvePackage(specifier);
  };

  return (specifier: string, fromDirectory: string): string => {
    const resolved = resolveTarget(specifier, fromDirectory);
    if (resolved !== undefined) return resolved;
    throw new Error(`Cannot resolve ${specifier} from ${fromDirectory}.`);
  };
};

const findTestFiles = (root: string): readonly string[] => {
  const results: string[] = [];
  const walk = (directory: string, prefix: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }))
      if (!entry.name.startsWith(".") && !skippedDirectories.has(entry.name)) {
        const relative =
          prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
        if (entry.isDirectory())
          walk(path.join(directory, entry.name), relative);
        else if (entry.isFile() && testFilePattern.test(entry.name))
          results.push(relative);
      }
  };
  walk(root, "");
  return results;
};

export const unitFilesFor = (directory: string) => {
  const root = realpathSync(directory);
  const resolveModule = createResolver(root);
  const files = new Set<string>();
  const integrations = new Set<string>();
  const problems: string[] = [];
  const read = (file: string) => readFileSync(path.join(root, file), "utf8");

  const visit = (file: string, chain: readonly string[], unit: boolean) => {
    const seen = unit ? files : integrations;
    if (seen.has(file)) return;
    seen.add(file);
    const trace = [...chain, file];
    const report = (message: string) => {
      problems.push(`${trace.join(" -> ")} — ${message}`);
    };
    const imports = scanRuntimeImports(read(file));
    if (unit && imports.dynamic) report("Use static imports in unit code.");
    const follow = (name: string) => {
      if (trusted.has(name) || (file === "oxfmt.config.ts" && name === "oxfmt"))
        return;
      if (
        !name.startsWith(".") &&
        !name.startsWith("@carry/") &&
        !name.startsWith("#src/")
      ) {
        if (unit) report(`Unit code cannot load ${name}.`);
        return;
      }
      const target = path
        .relative(
          root,
          resolveModule(name, path.dirname(path.join(root, file))),
        )
        .split(path.sep)
        .join("/");
      if (
        target.includes("node_modules/") ||
        target.startsWith("..") ||
        !target.endsWith(".ts")
      ) {
        if (unit) report(`Unverified unit import ${name}.`);
        return;
      }
      if (target.endsWith(".test.ts")) {
        report("Extract a helper instead of importing a test.");
        return;
      }
      if (unit) visit(target, trace, true);
      else if (target.includes("/test/")) visit(target, trace, false);
      else if (
        target.startsWith("packages/engine/src/") &&
        workflows.has(path.basename(target))
      )
        report("Workflow entry points require an e2e test.");
    };
    for (const specifier of imports.specifiers) follow(specifier);
  };
  const classify = (file: string) => {
    const tier = /\.(?<tier>unit|integration|e2e)\.test\.ts$/u.exec(file)
      ?.groups?.["tier"];
    if (
      tier === undefined ||
      !/^(?:apps|packages)\/[^/]+\/test\//u.test(file)
    ) {
      problems.push(`${file} — Use test/name.{unit,integration,e2e}.test.ts.`);
      return;
    }
    if (tier !== "unit" && !/^\/\/ Boundary \S/u.test(read(file)))
      problems.push(
        `${file} — Explain the real boundary in a leading // Boundary comment.`,
      );
    if (tier !== "e2e") visit(file, [], tier === "unit");
  };
  for (const file of findTestFiles(root)) classify(file);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  return [...files];
};
