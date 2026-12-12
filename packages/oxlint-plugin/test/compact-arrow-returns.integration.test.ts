// Boundary the CLI loads the real lint plugin in a temporary project.
import assert from "node:assert/strict";
import { test } from "node:test";

import { fixFixtures, lintFixtures } from "./compact-fixtures";

await test(`reports a block arrow containing one expression \
return`, async () => {
  const result = await lintFixtures("compact-arrow-returns", [
    {
      name: "compact.ts",
      source:
        "export const double = (value: number): number => { return value * " +
        "2; };\n",
    },
  ]);

  assert.deepEqual(
    result.diagnostics.filter(
      ({ code }) => code === "carry(compact-arrow-returns)",
    ),
    [
      {
        code: "carry(compact-arrow-returns)",
        filename: "compact.ts",
        line: 1,
        message: "Compact arrow function return.",
        severity: "warning",
      },
    ],
  );
});

await test(`preserves the exact return expression and is \
idempotent`, async () => {
  const fixtures = [
    {
      name: "compact.ts",
      source:
        "export const double = (value: number): number => {\n" +
        "  return value  * 2;\n" +
        "};\n",
    },
  ] as const;
  const firstResult = await fixFixtures("compact-arrow-returns", fixtures);

  assert.deepEqual(firstResult.fixtures, [
    {
      name: "compact.ts",
      source: "export const double = (value: number): number => value  * 2;\n",
    },
  ]);
  assert.deepEqual(firstResult.diagnostics, []);

  const secondResult = await fixFixtures(
    "compact-arrow-returns",
    firstResult.fixtures,
  );

  assert.deepEqual(secondResult.fixtures, firstResult.fixtures);
  assert.deepEqual(secondResult.diagnostics, []);
});

await test(`terminates a semicolonless arrow before an ASI-sensitive \
statement`, async () => {
  const fixtures = [
    {
      name: "semicolonless-member.ts",
      source:
        "declare function make(): number;\n" +
        "export const selected = () => {\n" +
        "  return make()\n" +
        "}\n" +
        "[0];\n",
    },
  ] as const;
  const firstResult = await fixFixtures("compact-arrow-returns", fixtures);

  assert.deepEqual(firstResult.fixtures, [
    {
      name: "semicolonless-member.ts",
      source:
        "declare function make(): number;\n" +
        "export const selected = () => make();\n" +
        "[0];\n",
    },
  ]);
  assert.deepEqual(firstResult.diagnostics, []);

  const secondResult = await fixFixtures(
    "compact-arrow-returns",
    firstResult.fixtures,
  );

  assert.deepEqual(secondResult.fixtures, firstResult.fixtures);
  assert.deepEqual(secondResult.diagnostics, []);
});

await test("preserves a for-loop header delimiter", async () => {
  const fixtures = [
    {
      name: "for-initializer.ts",
      source:
        "for (let callback = () => { return true }; callback(); ) break;\n",
    },
  ] as const;
  const firstResult = await fixFixtures("compact-arrow-returns", fixtures);

  assert.deepEqual(firstResult.fixtures, [
    {
      name: "for-initializer.ts",
      source: "for (let callback = () => true; callback(); ) break;\n",
    },
  ]);
  assert.deepEqual(firstResult.diagnostics, []);

  const secondResult = await fixFixtures(
    "compact-arrow-returns",
    firstResult.fixtures,
  );

  assert.deepEqual(secondResult.fixtures, firstResult.fixtures);
  assert.deepEqual(secondResult.diagnostics, []);
});

await test(`parenthesizes object literals and sequence \
expressions`, async () => {
  const result = await fixFixtures("compact-arrow-returns", [
    {
      name: "object.ts",
      source: "export const make = (value: number) => { return { value }; };\n",
    },
    {
      name: "sequence.ts",
      source:
        "declare const first: () => number;\n" +
        "declare const second: () => number;\n" +
        "export const run = () => { return first(), second(); };\n",
    },
    {
      name: "typed-object.ts",
      source:
        "export const makeReadonly = (value: number) => { return { value } " +
        "as const; };\n",
    },
  ]);

  assert.deepEqual(result.fixtures, [
    {
      name: "object.ts",
      source: "export const make = (value: number) => ({ value });\n",
    },
    {
      name: "sequence.ts",
      source:
        "declare const first: () => number;\n" +
        "declare const second: () => number;\n" +
        "export const run = () => (first(), second());\n",
    },
    {
      name: "typed-object.ts",
      source:
        "export const makeReadonly = (value: number) => ({ value } as " +
        "const);\n",
    },
  ]);
  assert.deepEqual(result.diagnostics, []);
});

await test(`leaves ineligible and comment-sensitive arrow bodies \
unchanged`, async () => {
  const identifierSegmentCount = 12;
  const longIdentifier = `very${"LongValue".repeat(identifierSegmentCount)}`;
  const fixtures = [
    {
      name: "bare.ts",
      source: "export const bare = (): void => { return; };\n",
    },
    {
      name: "comment.ts",
      source:
        "export const commented = (): number => {\n" +
        "  // keep this comment\n" +
        "  return 1;\n" +
        "};\n",
    },
    { name: "concise.ts", source: "export const concise = (): number => 1;\n" },
    {
      name: "multiple.ts",
      source:
        "export const multiple = (): number => { const value = 1; return " +
        "value; };\n",
    },
    {
      name: "over-width.ts",
      source:
        `const ${longIdentifier}: number = 1;\n` +
        "export const overWidth = (): number => {\n" +
        `  return ${longIdentifier};\n` +
        "};\n",
    },
  ] as const;
  const result = await fixFixtures("compact-arrow-returns", fixtures);

  assert.deepEqual(result.fixtures, fixtures);
  assert.deepEqual(
    result.diagnostics.filter(
      ({ code }) => code === "carry(compact-arrow-returns)",
    ),
    [],
  );
});
