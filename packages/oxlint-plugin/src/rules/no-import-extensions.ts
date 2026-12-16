/*
 * Rejects JavaScript and TypeScript file extensions in authored module
 * specifiers.
 * Example: `import { value } from "./value.ts"` must use the specifier
 * `"./value"`.
 */

import type { Context, CreateRule, ESTree } from "@oxlint/plugins";

import { getGlobalName } from "#src/rules/global-methods";

const forbiddenMessageId = "forbidden";
const messages = {
  [forbiddenMessageId]:
    "Module specifiers must not include JavaScript or TypeScript " +
    "file extensions.",
} as const satisfies Readonly<Record<typeof forbiddenMessageId, string>>;
const codeExtensionPattern = /\.(?:cjs|cts|js|jsx|mjs|mts|ts|tsx)$/iu;
const closingQuoteOffset = -1;
const fixableExtensionPattern = /\.(?:ts|mts|js|mjs)$/u;
const pathBoundaryPattern = /[?#]/u;

const getLiteralPath = (specifier: string): string => {
  const boundaryIndex = specifier.search(pathBoundaryPattern);

  return boundaryIndex < 0 ? specifier : specifier.slice(0, boundaryIndex);
};

const reportSpecifier = (
  context: Context,
  node: ESTree.Node,
  specifier: string,
): void => {
  const literalPath = getLiteralPath(specifier);
  if (!codeExtensionPattern.test(literalPath)) return;

  const extension = fixableExtensionPattern.exec(literalPath)?.[0];
  const raw = context.sourceCode.getText(node);
  /*
   * Preserve escapes and package export identities.
   * Literal relative paths have an unambiguous textual suffix to remove.
   */
  const canFix =
    extension !== undefined &&
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    raw.slice(1, closingQuoteOffset) === specifier;
  context.report({
    fix: (fixer) => {
      if (!canFix) return;
      const end = node.start + 1 + literalPath.length;
      return fixer.removeRange([end - extension.length, end]);
    },
    messageId: forbiddenMessageId,
    node,
  });
};

const reportStringSpecifier = (
  context: Context,
  source: ESTree.StringLiteral,
): void => {
  reportSpecifier(context, source, source.value);
};

const reportExpressionSpecifier = (
  context: Context,
  source: ESTree.Expression,
): void => {
  if (source.type === "Literal" && typeof source.value === "string") {
    reportSpecifier(context, source, source.value);
    return;
  }

  if (source.type !== "TemplateLiteral") return;

  if (source.expressions.length === 0) {
    const [quasi] = source.quasis;
    if (quasi !== undefined)
      reportSpecifier(context, source, quasi.value.cooked ?? quasi.value.raw);
    return;
  }

  const finalQuasiIndex = source.quasis.length - 1;

  for (const [index, quasi] of source.quasis.entries()) {
    const literal = quasi.value.cooked ?? quasi.value.raw;
    const boundaryIndex = literal.search(pathBoundaryPattern);

    if (index === finalQuasiIndex || boundaryIndex >= 0) {
      const literalPathEnd =
        boundaryIndex < 0 ? literal : literal.slice(0, boundaryIndex);
      if (codeExtensionPattern.test(literalPathEnd)) {
        context.report({ messageId: forbiddenMessageId, node: source });
        return;
      }
    }

    if (boundaryIndex >= 0) return;
  }
};

export const noImportExtensionsRule: CreateRule = {
  create: (context) => ({
    CallExpression: (node): void => {
      if (getGlobalName(context, node.callee) !== "require") return;

      const [argument] = node.arguments;
      if (argument !== undefined && argument.type !== "SpreadElement")
        reportExpressionSpecifier(context, argument);
    },
    ExportAllDeclaration: (node): void => {
      reportStringSpecifier(context, node.source);
    },
    ExportNamedDeclaration: (node): void => {
      if (node.source !== null) reportStringSpecifier(context, node.source);
    },
    ImportDeclaration: (node): void => {
      reportStringSpecifier(context, node.source);
    },
    ImportExpression: (node): void => {
      reportExpressionSpecifier(context, node.source);
    },
    TSExternalModuleReference: (node): void => {
      reportStringSpecifier(context, node.expression);
    },
    TSImportType: (node): void => {
      reportStringSpecifier(context, node.source);
    },
  }),
  meta: {
    docs: { description: messages[forbiddenMessageId] },
    fixable: "code",
    messages,
    schema: [],
    type: "problem",
  },
};
