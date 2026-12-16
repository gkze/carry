/*
 * Compacts safe one-return arrow blocks while preserving syntax, comments, and
 * ASI safety.
 * Example: `const read = () => { return value; };` becomes
 * `const read = () => value;`.
 */
import type { CreateRule, ESTree } from "@oxlint/plugins";

import { getLineWidth, lineWidthSchema } from "#src/rules/line-width";

const compactMessageId = "compact";
const notFoundIndex = -1;
const messages = {
  [compactMessageId]: "Compact arrow function return.",
} as const satisfies Readonly<Record<typeof compactMessageId, string>>;
const statementTerminatorAncestorTypes: ReadonlySet<ESTree.Node["type"]> =
  new Set([
    "ExportDefaultDeclaration",
    "ExpressionStatement",
    "ReturnStatement",
    "ThrowStatement",
    "TSExportAssignment",
  ]);
const conciseBodyWrapperTypes = [
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
] as const satisfies readonly ESTree.Expression["type"][];
type ConciseBodyWrapper = Extract<
  ESTree.Expression,
  Readonly<{ type: (typeof conciseBodyWrapperTypes)[number] }>
>;
const conciseBodyWrapperTypeSet: ReadonlySet<ESTree.Expression["type"]> =
  new Set(conciseBodyWrapperTypes);

const isConciseBodyWrapper = (
  expression: ESTree.Expression,
): expression is ConciseBodyWrapper =>
  conciseBodyWrapperTypeSet.has(expression.type);

const getOnlyReturnExpression = (
  node: ESTree.ArrowFunctionExpression,
): ESTree.Expression | undefined => {
  if (node.body.type !== "BlockStatement" || node.body.body.length !== 1)
    return undefined;

  const [statement] = node.body.body;

  return statement?.type === "ReturnStatement" && statement.argument !== null
    ? statement.argument
    : undefined;
};

const needsConciseBodyParentheses = (
  expression: ESTree.Expression,
): boolean => {
  if (
    expression.type === "ObjectExpression" ||
    expression.type === "SequenceExpression"
  )
    return true;
  if (isConciseBodyWrapper(expression))
    return needsConciseBodyParentheses(expression.expression);

  return false;
};

interface CompactionWidthCheck {
  readonly body: ESTree.FunctionBody;
  readonly lineWidth: number;
  readonly replacement: string;
  readonly sourceText: string;
}

const fitsSingleLine = ({
  body,
  lineWidth,
  replacement,
  sourceText,
}: CompactionWidthCheck): boolean => {
  if (/[\r\n]/u.test(replacement)) return true;

  const lineStart = sourceText.lastIndexOf("\n", body.start - 1) + 1;
  const nextLineStart = sourceText.indexOf("\n", body.end);
  const lineEnd =
    nextLineStart === notFoundIndex ? sourceText.length : nextLineStart;
  const compactLine =
    sourceText.slice(lineStart, body.start) +
    replacement +
    sourceText.slice(body.end, lineEnd);

  return compactLine.length <= lineWidth;
};

const isForHeaderDeclaration = (node: ESTree.VariableDeclaration): boolean => {
  const { parent } = node;

  return (
    (parent.type === "ForStatement" && parent.init === node) ||
    ((parent.type === "ForInStatement" || parent.type === "ForOfStatement") &&
      parent.left === node)
  );
};

const needsStatementTerminator = (
  node: ESTree.ArrowFunctionExpression,
): boolean => {
  let ancestor: ESTree.Node | null = node.parent;

  while (ancestor !== null && ancestor.end === node.end) {
    if (
      statementTerminatorAncestorTypes.has(ancestor.type) ||
      (ancestor.type === "VariableDeclaration" &&
        !isForHeaderDeclaration(ancestor))
    )
      return true;

    ancestor = ancestor.parent;
  }

  return false;
};

export const compactArrowReturnsRule: CreateRule = {
  create: (context) => {
    const lineWidth = getLineWidth(context.options);

    return {
      ArrowFunctionExpression: (node): void => {
        if (
          node.body.type !== "BlockStatement" ||
          context.sourceCode.getCommentsInside(node.body).length > 0
        )
          return;

        const expression = getOnlyReturnExpression(node);

        if (expression === undefined) return;

        const parenthesizeBody = needsConciseBodyParentheses(expression);
        const expressionText = context.sourceCode.text.slice(
          expression.start,
          expression.end,
        );
        const terminateStatement = needsStatementTerminator(node);
        const bodyReplacement = parenthesizeBody
          ? `(${expressionText})`
          : expressionText;
        const lineReplacement =
          bodyReplacement + (terminateStatement ? ";" : "");

        if (
          !fitsSingleLine({
            body: node.body,
            lineWidth,
            replacement: lineReplacement,
            sourceText: context.sourceCode.text,
          })
        )
          return;

        context.report({
          fix: (fixer) => [
            fixer.replaceTextRange(
              [node.body.start, expression.start],
              parenthesizeBody ? "(" : "",
            ),
            fixer.replaceTextRange(
              [expression.end, node.body.end],
              `${parenthesizeBody ? ")" : ""}${terminateStatement ? ";" : ""}`,
            ),
          ],
          messageId: compactMessageId,
          node: node.body,
        });
      },
    };
  },
  meta: {
    docs: { description: messages[compactMessageId] },
    fixable: "code",
    messages,
    schema: lineWidthSchema,
    type: "suggestion",
  },
};
