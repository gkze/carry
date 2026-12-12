// Boundary the CLI loads the real lint plugin in a temporary project.
import assert from "node:assert/strict";
import { test } from "node:test";

import { fixFixtures } from "./compact-fixtures";

const ruleName = "compact-control-statements";
const ruleCode = `carry(${ruleName})`;

await test(`uses an indented continuation when inline output would be \
unsafe`, async () => {
  const result = await fixFixtures(ruleName, [
    {
      name: "over-width.ts",
      source:
        "if (conditionWithADescriptiveName) {\n" +
        "  performOperationWithDescriptiveArguments(firstArgument, " +
        "secondArgument, thirdArgument);\n" +
        "}\n",
    },
    {
      name: "multiline-header.ts",
      source:
        "if (\n" +
        "  firstCondition &&\n" +
        "  secondCondition\n" +
        ") {\n" +
        '  console.log("ready");\n' +
        "}\n",
    },
    {
      name: "multiline-statement.ts",
      source: 'if (true) {\n  console.log(\n    "ready",\n  );\n}\n',
    },
    {
      name: "nested.ts",
      source:
        "while (true) {\n" +
        "  if (conditionWithADescriptiveName) {\n" +
        "    performOperationWithDescriptiveArguments(firstArgument, " +
        "secondArgument, thirdArgument);\n" +
        "  }\n" +
        "}\n",
    },
    {
      name: "next-line-block.ts",
      source: 'if (true)\n{\n  console.log("ready");\n}\n',
    },
    {
      name: "over-width-else.ts",
      source:
        "if (true) {\n" +
        '  console.log("then");\n' +
        "} else {\n" +
        "  performOperationWithDescriptiveArguments(firstArgument, " +
        "secondArgument, thirdArgument);\n" +
        "}\n",
    },
  ]);

  assert.deepEqual(result.fixtures, [
    {
      name: "over-width.ts",
      source:
        "if (conditionWithADescriptiveName)\n" +
        "  performOperationWithDescriptiveArguments(firstArgument, " +
        "secondArgument, thirdArgument);\n",
    },
    {
      name: "multiline-header.ts",
      source:
        "if (\n" +
        "  firstCondition &&\n" +
        "  secondCondition\n" +
        ")\n" +
        '  console.log("ready");\n',
    },
    {
      name: "multiline-statement.ts",
      source: 'if (true)\n  console.log(\n    "ready",\n  );\n',
    },
    {
      name: "nested.ts",
      source:
        "while (true) {\n" +
        "  if (conditionWithADescriptiveName)\n" +
        "    performOperationWithDescriptiveArguments(firstArgument, " +
        "secondArgument, thirdArgument);\n" +
        "}\n",
    },
    {
      name: "next-line-block.ts",
      source: 'if (true)\n  console.log("ready");\n',
    },
    {
      name: "over-width-else.ts",
      source:
        'if (true) console.log("then"); else\n' +
        "  performOperationWithDescriptiveArguments(firstArgument, " +
        "secondArgument, thirdArgument);\n",
    },
  ]);
  assert.deepEqual(
    result.diagnostics.filter(({ code }) => code === ruleCode),
    [],
  );
});

await test(`recognizes every ECMAScript line terminator when computing \
layout`, async () => {
  const result = await fixFixtures(ruleName, [
    {
      name: "carriage-return.ts",
      source:
        "while (true) {\r" +
        "  if (\r" +
        "    firstCondition &&\r" +
        "    secondCondition\r" +
        "  ) {\r" +
        '    console.log("ready");\r' +
        "  }\r" +
        "}\r",
    },
    {
      name: "line-separator.ts",
      source:
        "while (true) {\u2028" +
        "  if (\u2028" +
        "    firstCondition &&\u2028" +
        "    secondCondition\u2028" +
        "  ) {\u2028" +
        '    console.log("ready");\u2028' +
        "  }\u2028" +
        "}\u2028",
    },
    {
      name: "paragraph-separator.ts",
      source:
        "while (true) {\u2029" +
        "  if (\u2029" +
        "    firstCondition &&\u2029" +
        "    secondCondition\u2029" +
        "  ) {\u2029" +
        '    console.log("ready");\u2029' +
        "  }\u2029" +
        "}\u2029",
    },
  ]);

  assert.deepEqual(result.fixtures, [
    {
      name: "carriage-return.ts",
      source:
        "while (true) {\r" +
        "  if (\r" +
        "    firstCondition &&\r" +
        "    secondCondition\r" +
        "  )\n" +
        '    console.log("ready");\r' +
        "}\r",
    },
    {
      name: "line-separator.ts",
      source:
        "while (true) {\u2028" +
        "  if (\u2028" +
        "    firstCondition &&\u2028" +
        "    secondCondition\u2028" +
        "  )\n" +
        '    console.log("ready");\u2028' +
        "}\u2028",
    },
    {
      name: "paragraph-separator.ts",
      source:
        "while (true) {\u2029" +
        "  if (\u2029" +
        "    firstCondition &&\u2029" +
        "    secondCondition\u2029" +
        "  )\n" +
        '    console.log("ready");\u2029' +
        "}\u2029",
    },
  ]);
  assert.deepEqual(
    result.diagnostics.filter(({ code }) => code === ruleCode),
    [],
  );
});

await test(`leaves comments and structurally unsafe blocks \
unchanged`, async () => {
  const fixtures = [
    {
      name: "comment-inside.ts",
      source:
        'if (true) {\n  // retain this comment\n  console.log("ready");\n}\n',
    },
    {
      name: "comment-before-block.ts",
      source:
        'if (true) /* retain this comment */ {\n  console.log("ready");\n}\n',
    },
    {
      name: "comment-between-branches.ts",
      source:
        "if (true) {\n" +
        '  console.log("then");\n' +
        "} /* retain this comment */ else {\n" +
        '  console.log("else");\n' +
        "}\n",
    },
    { name: "empty.ts", source: "if (true) {}\n" },
    {
      name: "multiple.ts",
      source:
        'if (true) {\n  console.log("first");\n  console.log("second");\n}\n',
    },
    { name: "declaration.ts", source: "if (true) {\n  const value = 1;\n}\n" },
    {
      name: "nested-flow.ts",
      source: "while (true) {\n  if (ready) break;\n}\n",
    },
    {
      name: "dangling-else.ts",
      source: "if (outer) {\n  if (inner) action();\n} else fallback();\n",
    },
    { name: "standalone.ts", source: '{\n  console.log("ready");\n}\n' },
    {
      name: "try.ts",
      source:
        "try {\n" +
        '  console.log("ready");\n' +
        "} finally {\n" +
        '  console.log("done");\n' +
        "}\n",
    },
    {
      name: "over-width-suffix.ts",
      source:
        "do {\n" +
        "  performOperation();\n" +
        "} while " +
        "(conditionWithAnExtremelyDescriptiveNameThatNearlyFillsTheConfigured" +
        "SourceLineWidth);\n",
    },
  ] as const;
  const result = await fixFixtures(ruleName, fixtures);

  assert.deepEqual(result.fixtures, fixtures);
  assert.deepEqual(
    result.diagnostics.filter(({ code }) => code === ruleCode),
    [],
  );
});
