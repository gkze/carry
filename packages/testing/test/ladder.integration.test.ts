// Boundary resolve real TypeScript imports in disposable workspaces.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { unitFilesFor } from "@carry/root/test-policy";

const inspect = async (sources: Readonly<Record<string, string>>) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "carry ladder "));
  try {
    for (const [file, source] of Object.entries(sources)) {
      const target = path.join(root, "packages/engine", file);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, source);
    }
    return unitFilesFor(root);
  } finally {
    await fs.rm(root, { force: true, recursive: true });
  }
};

await test("unclassified tests and unexplained boundary tests fail lint", async () => {
  await assert.rejects(inspect({ "test/foo.test.ts": "" }), /Use test\/name/u);
  await assert.rejects(inspect({ "test/foo.spec.ts": "" }), /Use test\/name/u);
  for (const tier of ["integration", "e2e"])
    await assert.rejects(
      inspect({ [`test/foo.${tier}.test.ts`]: "" }),
      /Explain the real boundary/u,
    );
});

await test("unit rules reach local imports but ignore type-only edges", async () => {
  const files = await inspect({
    "package.json": '{"imports":{"#src/*":"./src/*.ts"}}',
    "src/value.ts":
      'import type {Stats} from "node:fs"; export type Value = Stats;',
    "test/foo.unit.test.ts": 'import "./helper";',
    "test/helper.ts": 'export * from "#src/value";',
  });
  assert.deepEqual(files.toSorted(), [
    "packages/engine/src/value.ts",
    "packages/engine/test/foo.unit.test.ts",
    "packages/engine/test/helper.ts",
  ]);
});

await test("a helper cannot hide I/O from a unit test", async () => {
  await assert.rejects(
    inspect({
      "test/foo.unit.test.ts": 'import "./helper";',
      "test/helper.ts": 'import "node:fs/promises";',
    }),
    /foo\.unit\.test\.ts -> .*helper\.ts .*node:fs/u,
  );
});

await test("integration helpers cannot start a workflow", async () => {
  const fixture = {
    "src/program.ts": "export const refresh = true;",
    "test/helper.ts": 'import "../src/program";',
  };
  const body = '// Boundary real workflow.\nimport "./helper";';
  await assert.rejects(
    inspect({ ...fixture, "test/foo.integration.test.ts": body }),
    /Workflow entry points/u,
  );
  assert.deepEqual(
    await inspect({ ...fixture, "test/foo.e2e.test.ts": body }),
    [],
  );
});

await test("resolves workspace exports and commented tsconfig paths", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "carry ladder "));
  try {
    const files: Readonly<Record<string, string>> = {
      "oxfmt.config.ts":
        'import { defineConfig } from "oxfmt";\n' +
        "export default defineConfig({});\n",
      "packages/domain/package.json":
        '{"name":"@carry/domain","exports":{"./plan":"./src/plan.ts"}}',
      "packages/domain/src/plan.ts": "export const plan = 1;\n",
      "packages/engine/test/foo.unit.test.ts":
        'import "@carry/domain/plan";\nimport "@carry/root/oxfmt";\n',
      "tsconfig.json":
        "{\n  /* JSONC comment */\n" +
        '  "compilerOptions": ' +
        '{ "paths": { "@carry/root/*": ["./*.config.ts"] } }\n}\n',
    };
    for (const [file, source] of Object.entries(files)) {
      const target = path.join(root, file);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, source);
    }
    assert.deepEqual(unitFilesFor(root).toSorted(), [
      "oxfmt.config.ts",
      "packages/domain/src/plan.ts",
      "packages/engine/test/foo.unit.test.ts",
    ]);
  } finally {
    await fs.rm(root, { force: true, recursive: true });
  }
});

await test("unit code rejects dynamic imports but accepts examples in strings", async () => {
  const unit = "test/foo.unit.test.ts";
  for (const source of [
    'void import /* comment */ ("node:fs");',
    "const load = (file: string) => import(file);",
  ])
    await assert.rejects(inspect({ [unit]: source }), /Use static imports/u);
  assert.deepEqual(
    await inspect({ [unit]: 'const example = "import(module)";' }),
    ["packages/engine/test/foo.unit.test.ts"],
  );
});
