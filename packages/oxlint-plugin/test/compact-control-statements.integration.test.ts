// Boundary the CLI loads the real lint plugin in a temporary project.
import assert from "node:assert/strict";
import { test } from "node:test";

import { fixFixtures, lintFixtures } from "./compact-fixtures";

const ruleName = "compact-control-statements";
const ruleCode = `carry(${ruleName})`;

await test("reports a safe single-statement if block", async () => {
  const result = await lintFixtures(ruleName, [
    { name: "if.ts", source: 'if (true) {\n  console.log("ready");\n}\n' },
  ]);

  assert.deepEqual(
    result.diagnostics.filter(({ code }) => code === ruleCode),
    [
      {
        code: ruleCode,
        filename: "if.ts",
        line: 1,
        message: "Compact single-statement control block.",
        severity: "warning",
      },
    ],
  );
});

await test(`compacts an inline-safe block exactly and is \
idempotent`, async () => {
  const fixtures = [
    { name: "if.ts", source: 'if (true) {\n  console.log("ready");\n}\n' },
  ] as const;
  const firstResult = await fixFixtures(ruleName, fixtures);

  assert.deepEqual(firstResult.fixtures, [
    { name: "if.ts", source: 'if (true) console.log("ready");\n' },
  ]);
  assert.deepEqual(
    firstResult.diagnostics.filter(({ code }) => code === ruleCode),
    [],
  );

  const secondResult = await fixFixtures(ruleName, firstResult.fixtures);

  assert.deepEqual(secondResult.fixtures, firstResult.fixtures);
  assert.deepEqual(
    secondResult.diagnostics.filter(({ code }) => code === ruleCode),
    [],
  );
});

await test(`terminates a semicolonless statement before the next \
line`, async () => {
  const fixtures = [
    {
      name: "semicolonless-next-line.ts",
      source:
        "declare const ready: boolean;\n" +
        "declare function act(): void;\n" +
        "declare function use(value: number): void;\n" +
        "if (ready) {\n" +
        "  act()\n" +
        "}\n" +
        "[1].forEach(use);\n",
    },
  ] as const;
  const firstResult = await fixFixtures(ruleName, fixtures);

  assert.deepEqual(firstResult.fixtures, [
    {
      name: "semicolonless-next-line.ts",
      source:
        "declare const ready: boolean;\n" +
        "declare function act(): void;\n" +
        "declare function use(value: number): void;\n" +
        "if (ready) act();\n" +
        "[1].forEach(use);\n",
    },
  ]);
  assert.deepEqual(
    firstResult.diagnostics.filter(({ code }) => code === ruleCode),
    [],
  );

  const secondResult = await fixFixtures(ruleName, firstResult.fixtures);

  assert.deepEqual(secondResult.fixtures, firstResult.fixtures);
  assert.deepEqual(
    secondResult.diagnostics.filter(({ code }) => code === ruleCode),
    [],
  );
});

await test("supports the finite control and statement contract", async () => {
  const result = await fixFixtures(ruleName, [
    { name: "break.ts", source: "for (;;) {\n  break;\n}\n" },
    {
      name: "continue.ts",
      source: "for (const value of []) {\n  continue;\n}\n",
    },
    { name: "debugger.ts", source: "while (false) {\n  debugger;\n}\n" },
    {
      name: "expression.ts",
      source: "for (const key in {}) {\n  console.log(key);\n}\n",
    },
    {
      name: "if-else.ts",
      source:
        "if (true) {\n" +
        '  console.log("then");\n' +
        "} else {\n" +
        '  console.log("else");\n' +
        "}\n",
    },
    {
      name: "return.ts",
      source:
        "const value = (() => {\n" +
        "  if (true) {\n" +
        "    return 1;\n" +
        "  }\n" +
        "  return 0;\n" +
        "})();\n",
    },
    {
      name: "throw.ts",
      source: 'do {\n  throw new Error("stop");\n} while (false);\n',
    },
  ]);

  assert.deepEqual(result.fixtures, [
    { name: "break.ts", source: "for (;;) break;\n" },
    { name: "continue.ts", source: "for (const value of []) continue;\n" },
    { name: "debugger.ts", source: "while (false) debugger;\n" },
    {
      name: "expression.ts",
      source: "for (const key in {}) console.log(key);\n",
    },
    {
      name: "if-else.ts",
      source: 'if (true) console.log("then"); else console.log("else");\n',
    },
    {
      name: "return.ts",
      source:
        "const value = (() => {\n  if (true) return 1;\n  return 0;\n})();\n",
    },
    {
      name: "throw.ts",
      source: 'do throw new Error("stop"); while (false);\n',
    },
  ]);
  assert.deepEqual(
    result.diagnostics.filter(({ code }) => code === ruleCode),
    [],
  );
});
