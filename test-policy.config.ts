/** Resolve the unit import graph before Oxlint applies its purity rules. */
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";

import { Glob, resolveSync, Transpiler } from "bun";

const parser = new Transpiler({ loader: "ts" });
const trusted = new Set([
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
const tests = new Glob(
  "**/*{.test,.spec,_test,_spec}.{ts,tsx,js,jsx,mts,cts,mjs,cjs}",
);

export const unitFilesFor = (directory: string) => {
  const root = realpathSync(directory);
  const files = new Set<string>();
  const integrations = new Set<string>();
  const problems: string[] = [];
  const read = (file: string) => readFileSync(path.join(root, file), "utf8");

  const visit = (file: string, chain: readonly string[], unit: boolean) => {
    const seen = unit ? files : integrations;
    if (seen.has(file)) return;
    seen.add(file);
    const source = read(file);
    const trace = [...chain, file];
    const report = (message: string) => {
      problems.push(`${trace.join(" -> ")} — ${message}`);
    };
    if (unit && /\bimport\s*\(/u.test(source))
      report("Use static imports in unit code.");
    const follow = (name: string) => {
      if (trusted.has(name) || (file === "oxfmt.config.ts" && name === "oxfmt"))
        return;
      if (!name.startsWith(".") && !name.startsWith("@carry/")) {
        if (unit) report(`Unit code cannot load ${name}.`);
        return;
      }
      const target = path.relative(
        root,
        resolveSync(name, path.dirname(path.join(root, file))),
      );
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
    for (const entry of parser.scan(source).imports) follow(entry.path);
  };
  const classify = (file: string) => {
    if (file.includes("node_modules/") || file.includes("/dist/")) return;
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
  for (const file of tests.scanSync({ cwd: root })) classify(file);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  return [...files];
};
