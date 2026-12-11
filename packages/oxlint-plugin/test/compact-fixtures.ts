import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { execute, repository } from "./support";

interface Fixture {
  readonly name: string;
  readonly source: string;
}

const runFixtures = async (
  rule: string,
  fixtures: readonly Fixture[],
  fix: boolean,
) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "carry-compact-"));
  try {
    const config = path.join(directory, "oxlint.config.ts");
    const plugin = import.meta.resolve("@carry/oxlint-plugin");
    await fs.writeFile(
      config,
      "export default { plugins: [], " +
        'categories: { correctness: "off" }, ' +
        'jsPlugins: [{ name: "carry", ' +
        `specifier: ${JSON.stringify(plugin)} }], ` +
        `rules: { "carry/${rule}": ${JSON.stringify(
          rule.startsWith("compact-") ? ["warn", { lineWidth: 100 }] : "warn",
        )} } };`,
    );
    for (const entry of fixtures) {
      const file = path.join(directory, entry.name);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, entry.source);
    }
    const result = await execute(
      process.execPath,
      [
        path.join(repository, "node_modules/oxlint/bin/oxlint"),
        "--disable-nested-config",
        "--format",
        "agent",
        "--config",
        config,
        ...(fix ? ["--fix"] : []),
        directory,
      ],
      repository,
      { BUN_INSTALL_AUTO: "disable" },
    );
    const diagnostics = Array.from(
      result.stdout.matchAll(
        new RegExp(
          String.raw`^(?<filename>.*?):(?<line>\d+):\d+: warning ` +
            String.raw`(?<code>carry\([^)]+\)): (?<message>.*)$`,
          "gmu",
        ),
      ),
      (match) => ({
        code: match.groups?.["code"],
        filename: path.basename(match.groups?.["filename"] ?? ""),
        line: Number(match.groups?.["line"]),
        message: match.groups?.["message"],
        severity: "warning",
      }),
    );
    return {
      diagnostics,
      fixtures: await Promise.all(
        fixtures.map(async (entry) => ({
          name: entry.name,
          source: await fs.readFile(path.join(directory, entry.name), "utf8"),
        })),
      ),
    };
  } finally {
    await fs.rm(directory, { force: true, recursive: true });
  }
};

export const lintFixtures = (rule: string, fixtures: readonly Fixture[]) =>
  runFixtures(rule, fixtures, false);

export const fixFixtures = (rule: string, fixtures: readonly Fixture[]) =>
  runFixtures(rule, fixtures, true);
