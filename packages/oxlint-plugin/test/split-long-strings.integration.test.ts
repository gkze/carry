// Boundary the CLI loads the real lint plugin in a temporary project.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";

import { execute, fixture, repository } from "./support";

const longText = "a".repeat(120);

const withLinter = (
  use: (
    directory: string,
    lint: (fix?: boolean) => Promise<string>,
  ) => Promise<void>,
  options: readonly unknown[] = [{ lineWidth: 100 }],
) =>
  fixture(async (directory) => {
    const config = path.join(directory, "oxlint.config.ts");
    const plugin = import.meta.resolve("@carry/oxlint-plugin");
    await fs.writeFile(
      config,
      "export default { plugins: [], " +
        'categories: { correctness: "off" }, ' +
        'jsPlugins: [{ name: "carry", ' +
        `specifier: ${JSON.stringify(plugin)} }], ` +
        'rules: { "carry/split-long-strings": ' +
        `["warn", ...${JSON.stringify(options)}] } };`,
    );
    const lint = async (fix = false) => {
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
      return result.stdout;
    };
    await use(directory, lint);
  });

await test(`loaded plugin diagnoses, fixes exact bytes, and reaches a fixed \
point`, () =>
  withLinter(async (directory, lint) => {
    const file = path.join(directory, "annotated.ts");
    await fs.writeFile(file, `export const value: string = "${longText}";\n`);
    assert.match(
      await lint(),
      new RegExp(
        String.raw`annotated\.ts:1:30: warning ` +
          String.raw`carry\(split-long-strings\): ` +
          String.raw`Split long string literal\.`,
        "u",
      ),
    );
    await lint(true);
    const expected =
      `export const value: string = ("${"a".repeat(66)}" +\n` +
      `  "${"a".repeat(54)}");\n`;
    assert.equal(await fs.readFile(file, "utf8"), expected);
    assert.doesNotMatch(await lint(true), /Split long string literal/u);
    assert.equal(await fs.readFile(file, "utf8"), expected);
    await execute(
      process.execPath,
      [
        path.join(repository, "node_modules/oxfmt/bin/oxfmt"),
        "--config",
        path.join(repository, "oxfmt.config.ts"),
        "--write",
        file,
      ],
      repository,
    );
    assert.doesNotMatch(await lint(), /Split long string literal/u);
    const formatted = await fs.readFile(file, "utf8");
    await lint(true);
    assert.equal(await fs.readFile(file, "utf8"), formatted);
  }));

await test("preserves escaped values and all accepted string contexts", () =>
  withLinter(async (directory, lint) => {
    const emoji = "😀".repeat(90);
    const value = `alpha beta gamma delta "quoted" \\ slash\n\t${emoji}`;
    const literal = JSON.stringify(value);
    const cases = [
      `export const value: string = ${literal};`,
      `export const value = ${literal} as string;`,
      `export const value = <string>${literal};`,
      `export const value = (): string => ${literal};`,
      `export function value(): string { return ${literal}; }`,
    ];
    for (const [index, source] of cases.entries()) {
      const file = path.join(directory, `accepted-${index}.ts`);
      await fs.writeFile(file, `${source}\n`);
      await lint(true);
      const fixed = await fs.readFile(file, "utf8");
      assert.notEqual(fixed, `${source}\n`);
      // Execute the rewritten TypeScript in a separate Bun process.
      await fs.writeFile(
        path.join(directory, "verify.ts"),
        `import { value } from "./accepted-${index}.ts"; ` +
          'if ((typeof value === "function" ? value() : value) !== ' +
          `${literal}) throw new Error("Changed value");`,
      );
      await execute(
        process.execPath,
        ["--no-install", path.join(directory, "verify.ts")],
        repository,
      );
      await lint(true);
      assert.equal(await fs.readFile(file, "utf8"), fixed);
    }
  }));

await test("leaves literal-sensitive and unsupported contexts unchanged", () =>
  withLinter(async (directory, lint) => {
    const literal = JSON.stringify(longText);
    const cases = [
      `const value = ${literal};`,
      `const value = [${literal} as string];`,
      `consume(${literal} as string);`,
      `const value = (${literal} as string) + "suffix";`,
      `const value = ${literal} as const;`,
      `${literal}; export {};`,
      `const view = <div title={${literal} as string} />;`,
      `type Value = ${literal};`,
      `import value from ${literal};`,
      `const value = { text: ${literal} as string };`,
      `const value = (${literal} as string) satisfies string;`,
      "const value = (): string => { " +
        `const inner = () => ${literal}; return inner(); };`,
      `const value: string = "short";`,
    ];
    for (const [index, source] of cases.entries())
      await fs.writeFile(
        path.join(directory, `unsafe-${index}.tsx`),
        `${source}\n`,
      );
    assert.doesNotMatch(await lint(true), /Split long string literal/u);
    for (const [index, source] of cases.entries())
      assert.equal(
        await fs.readFile(path.join(directory, `unsafe-${index}.tsx`), "utf8"),
        `${source}\n`,
      );
  }));

await test("declines impossible widths", () =>
  withLinter(
    async (directory, lint) => {
      const file = path.join(directory, "narrow.ts");
      const source = `export const value: string = "${longText}";\n`;
      await fs.writeFile(file, source);
      assert.doesNotMatch(await lint(true), /Split long string literal/u);
      assert.equal(await fs.readFile(file, "utf8"), source);
    },
    [{ lineWidth: 10 }],
  ));

await test(`omitted options use the default width through the public \
plugin`, () =>
  withLinter(async (directory, lint) => {
    const file = path.join(directory, "default.ts");
    await fs.writeFile(file, `export const value: string = "${longText}";\n`);
    await lint(true);
    assert.equal(
      await fs.readFile(file, "utf8"),
      `export const value: string = ("${"a".repeat(46)}" +\n` +
        `  "${"a".repeat(74)}");\n`,
    );
  }, []));

await test("invalid plugin options fail before rewriting source", async () => {
  const cases = [
    [null],
    [{ lineWidth: 0 }],
    [{ lineWidth: 1.5 }],
    [{ lineWidth: "80" }],
    [{ unexpected: true }],
    [{ lineWidth: 80 }, {}],
  ];
  for (const options of cases)
    await withLinter(async (directory, lint) => {
      const file = path.join(directory, "invalid-options.ts");
      const source = `export const value: string = "${longText}";\n`;
      await fs.writeFile(file, source);
      await assert.rejects(
        lint(true),
        /Options validation failed for rule 'carry\/split-long-strings'/u,
      );
      assert.equal(await fs.readFile(file, "utf8"), source);
    }, options);
});
