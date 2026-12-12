// Boundary the CLI loads the real lint plugin in a temporary project.
import assert from "node:assert/strict";
import process from "node:process";
import { test } from "node:test";

import { fixFixtures, lintFixtures } from "./compact-fixtures";
import { execute, repository } from "./support";

await test(`function conversion preserves call-only eligibility and lexical \
hazards`, async () => {
  const safe = [
    {
      name: "safe.ts",
      source:
        "export {};\n" +
        "function twice(value: number) { return value * 2; }\n" +
        "console.log(twice(3));\n",
    },
  ];
  const fixed = await fixFixtures("const-arrow-functions", safe);
  assert.match(fixed.fixtures[0]?.source ?? "", /const twice =/u);
  assert.equal(fixed.diagnostics.length, 0);
  assert.deepEqual(
    (await fixFixtures("const-arrow-functions", fixed.fixtures)).fixtures,
    fixed.fixtures,
  );
  const unsafe = [
    "read(); function read() { return 1; }",
    "function read() { return this.value; } read();",
    "function read() { return arguments[0]; } read();",
    "function read() {} const escaped = read;",
    "function Read() {} new Read();",
    "export function read() { return 1; }",
    "function* read() { yield 1; } read();",
  ].map((source, index) => ({
    name: `unsafe-${index}.ts`,
    source: `export {};\n${source}`,
  }));
  assert.deepEqual(
    (await fixFixtures("const-arrow-functions", unsafe)).fixtures,
    unsafe,
  );
});

await test(`exported const policy follows named exports and permits exact \
declarations`, async () => {
  const result = await lintFixtures("explicit-exported-const-types", [
    {
      name: "invalid.ts",
      source:
        "export const direct = 1;\n" +
        "const later = 2; export { later };\n" +
        "const aliased = 3; export { aliased as publicValue };\n",
    },
    {
      name: "valid.ts",
      source:
        "export const typed: number = 1;\n" +
        "export const exact = { value: 1 } as const;\n" +
        "export const fn = () => 1;\n" +
        "const local = 2;\n",
    },
  ]);
  assert.equal(result.diagnostics.length, 3);
  assert.ok(
    result.diagnostics.every((entry) => entry.filename === "invalid.ts"),
  );
});

await test(`definite assignment policy distinguishes declarations from \
expression assertions`, async () => {
  const result = await lintFixtures("no-definite-assignment-assertions", [
    {
      name: "invalid.ts",
      source:
        "class A { value!: string; }\n" +
        "let value!: string;\n" +
        "class B { accessor value!: string; }\n" +
        "class C { #value!: string; }\n",
    },
    {
      name: "valid.ts",
      source:
        "class A { value?: string; }\n" +
        "let value: string;\n" +
        "const other: string | undefined = 'a'; other!;\n",
    },
  ]);
  assert.equal(result.diagnostics.length, 4);
  assert.ok(
    result.diagnostics.every((entry) => entry.filename === "invalid.ts"),
  );
});

await test(`import extension policy covers module syntax and respects \
shadowing`, async () => {
  const result = await lintFixtures("no-import-extensions", [
    {
      name: "invalid.ts",
      source: [
        'import "./a.ts";',
        'export * from "./b.js";',
        'void import("./c.mjs");',
        'type T = import("./d.ts").T;',
        'import e = require("./e.cts");',
        'require("./f.cjs");',
      ].join("\n"),
    },
    {
      name: "valid.ts",
      source:
        'import data from "./data.json"; import "./module"; function ' +
        "local(require: (s: string) => void) { " +
        'require("./not-a-module.js"); }',
    },
  ]);
  assert.equal(result.diagnostics.length, 6);
  assert.ok(
    result.diagnostics.every((entry) => entry.filename === "invalid.ts"),
  );
});

await test(`import extension fixes preserve syntax and leave ambiguous paths \
unchanged`, async () => {
  const source = [
    'import "./a.ts";',
    "export * from '../b.mts';",
    'export { value } from "./c.js";',
    'void import("./d.mjs?raw#part");',
    'type T = import("./e.ts").T;',
    'import f = require("./f.ts");',
    'require("./g.js");',
    "void import(`./h.mts`);",
  ].join("\n");
  const expected = [
    'import "./a";',
    "export * from '../b';",
    'export { value } from "./c";',
    'void import("./d?raw#part");',
    'type T = import("./e").T;',
    'import f = require("./f");',
    'require("./g");',
    "void import(`./h`);",
  ].join("\n");
  const fixed = await fixFixtures("no-import-extensions", [
    { name: "fixed.ts", source },
  ]);
  assert.equal(fixed.fixtures[0]?.source, expected);
  assert.equal(fixed.diagnostics.length, 0);
  assert.deepEqual(
    (await fixFixtures("no-import-extensions", fixed.fixtures)).fixtures,
    fixed.fixtures,
  );
  const unchanged = [
    {
      name: "unchanged.ts",
      source: [
        'import "package/subpath.js";',
        'import "./component.tsx";',
        'import "./common.cjs";',
        'import "./data.json";',
        "void import(`./${name}.ts`);",
        String.raw`import "./escaped\u002ets";`,
        "function local(require: (s: string) => void) { " +
          'require("./local.js"); }',
      ].join("\n"),
    },
  ];
  const result = await fixFixtures("no-import-extensions", unchanged);
  assert.deepEqual(result.fixtures, unchanged);
  assert.equal(result.diagnostics.length, 5);
});

await test(`function fixes preserve initialization order and statement \
boundaries`, async () => {
  const fixtures = [
    {
      name: "hoisting.ts",
      source:
        "export {};\n" +
        "console.log(outer());\n" +
        "function inner() { return 1; }\n" +
        "function outer() { return inner(); }\n",
    },
    {
      name: "same-line.ts",
      source:
        "export {}; function inner() { return 1; } console.log(inner()); " +
        "function other() { return 2; } console.log(other());",
    },
  ];
  const fixed = await fixFixtures("const-arrow-functions", fixtures);
  assert.equal(fixed.fixtures[0]?.source, fixtures[0]?.source);
  assert.match(fixed.fixtures[1]?.source ?? "", /const inner/u);
  for (const [index, entry] of fixed.fixtures.entries()) {
    const original = fixtures[index];
    assert.ok(original !== undefined);
    assert.equal(
      (await execute(process.execPath, ["-e", entry.source], repository))
        .stdout,
      (await execute(process.execPath, ["-e", original.source], repository))
        .stdout,
    );
  }
  assert.deepEqual(
    (await fixFixtures("const-arrow-functions", fixed.fixtures)).fixtures,
    fixed.fixtures,
  );
});
