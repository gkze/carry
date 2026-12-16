import assert from "node:assert/strict";
import { test } from "node:test";

import { scanRuntimeImports } from "#src/imports";

await test("collects static runtime imports, re-exports, and require calls", () => {
  const source = [
    'import "./side-effect";',
    'import def from "./default";',
    'import * as ns from "./namespace";',
    'import { a, type B, c as d } from "./mixed";',
    'import type from "./default-named-type";',
    'import { type as renamed } from "./type-as-value";',
    'import eq = require("./equals-require");',
    'export * from "./star-reexport";',
    'export * as re from "./ns-reexport";',
    'export { x, type Y } from "./mixed-reexport";',
    'const mod = require("./cjs");',
  ].join("\n");

  assert.deepEqual(scanRuntimeImports(source).specifiers, [
    "./side-effect",
    "./default",
    "./namespace",
    "./mixed",
    "./default-named-type",
    "./type-as-value",
    "./equals-require",
    "./star-reexport",
    "./ns-reexport",
    "./mixed-reexport",
    "./cjs",
  ]);
});

await test("ignores type-only imports and re-exports", () => {
  const source = [
    'import type { Stats } from "node:fs";',
    'import type Default from "./types";',
    'import type * as Types from "./ns-types";',
    'import { type OnlyA, type OnlyB as Alias } from "./named-types";',
    'export type * from "./reexport-types";',
    'export type { Foo } from "./reexport-named-types";',
    'export { type Bar } from "./reexport-inline-type";',
  ].join("\n");

  assert.deepEqual(scanRuntimeImports(source).specifiers, []);
});

await test("ignores imports inside comments, strings, templates, and regexes", () => {
  const source = [
    '// import "commented-out";',
    '/* export * from "block-commented"; */',
    String.raw`const text = "import \"in-string\";";`,
    "const single = 'require(\"in-single\");';",
    'const quotedRegex = /"/u;',
    String.raw`const slashRegex = /^\/\/ import "in-regex"/u;`,
    'const tpl = `import "in-template" ${\'nested\'} require("still-tpl")`;',
    'const member = obj.require("not-global");',
    'import "./real-after-literals";',
  ].join("\n");

  assert.deepEqual(scanRuntimeImports(source).specifiers, [
    "./real-after-literals",
  ]);
});

await test("empty import and export clauses still evaluate their modules", () => {
  const source = [
    'import { /* deliberately empty */ } from "./read";',
    'export {} from "./write";',
  ].join("\n");
  assert.deepEqual(scanRuntimeImports(source).specifiers, [
    "./read",
    "./write",
  ]);
});

await test("dynamic loads are syntax, not text in comments or type queries", () => {
  const source = [
    'type Stats = import("node:fs").Stats;',
    '// import("example");',
    'const text = "import(mod)";',
  ].join("\n");
  assert.deepEqual(scanRuntimeImports(source), {
    dynamic: false,
    specifiers: [],
  });
  assert.deepEqual(scanRuntimeImports('import /* comment */ ("./disk");'), {
    dynamic: true,
    specifiers: ["./disk"],
  });
  assert.equal(scanRuntimeImports("import(variable)").dynamic, true);
});
