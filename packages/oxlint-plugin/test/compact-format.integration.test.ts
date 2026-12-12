// Boundary the CLI loads the real lint plugin in a temporary project.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";

import lintConfig from "../../../oxlint.config";
import { execute, fixture, repository } from "./support";

await test(`configured syntax rules are stable after one lint and format \
pass`, () =>
  fixture(async (directory) => {
    const file = path.join(directory, "source.ts");
    const config = path.join(directory, "oxlint.config.ts");
    const plugin = import.meta.resolve("@carry/oxlint-plugin");
    const rules = Object.fromEntries(
      (
        [
          "eslint/arrow-body-style",
          "eslint/curly",
          "carry/compact-arrow-returns",
          "carry/compact-control-statements",
          "carry/split-long-strings",
        ] as const
      ).map((name) => [name, lintConfig.rules[name]]),
    );
    await fs.writeFile(
      config,
      `export default ${JSON.stringify({
        categories: { correctness: "off" },
        jsPlugins: [{ name: "carry", specifier: plugin }],
        plugins: ["eslint"],
        rules,
      })};`,
    );
    await fs.writeFile(
      file,
      [
        "",
        "const values: number[] = [];",
        "const object = () => { return { value: 2 }; };",
        "const descriptiveFunctionNameThatForcesWrapping = () => { " +
          "return object().value + object().value + object().value + " +
          "object().value; };",
        'const text: string = "a string whose deliberately wide ' +
          "declaration tests whether formatting creates another lint " +
          'fix after wrapping the source";',
        "if (descriptiveFunctionNameThatForcesWrapping() === 8) { " +
          "if (text.length > 0) { object(); } }",
        "const commented = () => { /* preserve this comment */ " +
          "return object(); };",
        "commented();",
        "for (const value of [1, 2]) { values.push(value); }",
        "if (values.length === 2) { values.push(object().value); } " +
          'else { throw new Error("wrong branch"); }',
        "console.log(JSON.stringify(values));",
        "",
      ].join("\n"),
    );
    const run = () =>
      execute(process.execPath, ["--no-install", file], repository);
    const original = await run();
    assert.equal(original.stdout.trim(), "[1,2,2]");
    const lint = (fix: boolean) =>
      execute(
        process.execPath,
        [
          path.join(repository, "node_modules/oxlint/bin/oxlint"),
          "--disable-nested-config",
          "--config",
          config,
          ...(fix ? ["--fix"] : []),
          file,
        ],
        repository,
      );
    const format = () =>
      execute(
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
    await lint(true);
    await format();
    await lint(false);
    const first = await fs.readFile(file, "utf8");
    await lint(true);
    assert.equal(await fs.readFile(file, "utf8"), first);
    await format();
    assert.equal(await fs.readFile(file, "utf8"), first);
    assert.equal((await run()).stdout, original.stdout);
  }));
