/*
 * Removes braces from safe single-statement control blocks under the
 * configured line width.
 * Example: `if (ready) { return value; }` becomes `if (ready) return value;`.
 */
import type { CreateRule, ESTree, SourceCode } from "@oxlint/plugins";

import { getLineWidth, lineWidthSchema } from "#src/rules/line-width";

const indentText = "  ";
const compactMessageId = "compact";
const notFoundIndex = -1;
const messages = {
  [compactMessageId]: "Compact single-statement control block.",
} as const satisfies Readonly<Record<typeof compactMessageId, string>>;
const compactableStatementTypes: ReadonlySet<ESTree.Node["type"]> = new Set([
  "BreakStatement",
  "ContinueStatement",
  "DebuggerStatement",
  "ExpressionStatement",
  "ReturnStatement",
  "ThrowStatement",
]);
const lineBreakCharacters = ["\n", "\r", "\u2028", "\u2029"] as const;
const directlyControlledParentTypes = [
  "DoWhileStatement",
  "ForInStatement",
  "ForOfStatement",
  "ForStatement",
  "WhileStatement",
] as const satisfies readonly ESTree.Node["type"][];
type DirectlyControlledParent = Extract<
  ESTree.Node,
  Readonly<{ type: (typeof directlyControlledParentTypes)[number] }>
>;
const directlyControlledParentTypeSet: ReadonlySet<ESTree.Node["type"]> =
  new Set(directlyControlledParentTypes);

const isDirectlyControlledParent = (
  node: ESTree.Node,
): node is DirectlyControlledParent =>
  directlyControlledParentTypeSet.has(node.type);

interface Replacement {
  readonly prefix: string;
  readonly start: number;
  readonly suffix: string;
  readonly text: string;
}

const getReplacementStart = (text: string, blockStart: number): number => {
  let start = blockStart;

  while (start > 0 && (text[start - 1] === " " || text[start - 1] === "\t"))
    start -= 1;

  return start;
};

const hasLineBreak = (text: string): boolean =>
  lineBreakCharacters.some((character) => text.includes(character));

const getLineStart = (text: string, offset: number): number =>
  Math.max(
    ...lineBreakCharacters.map((character) =>
      text.lastIndexOf(character, offset - 1),
    ),
  ) + 1;

const getLineEnd = (text: string, offset: number): number =>
  Math.min(
    ...lineBreakCharacters.map((character) => {
      const lineEnd = text.indexOf(character, offset);

      return lineEnd === notFoundIndex ? text.length : lineEnd;
    }),
  );

const getLineIndent = (text: string, offset: number): string =>
  /^[\t ]*/u.exec(text.slice(getLineStart(text, offset)))?.[0] ?? "";

const getHeaderStart = (
  sourceCode: SourceCode,
  node: ESTree.BlockStatement,
): number => {
  const { parent } = node;

  if (parent.type === "IfStatement" && parent.alternate === node)
    return sourceCode.getTokenBefore(node)?.start ?? parent.start;

  return parent.start;
};

const isDirectlyControlledBlock = (node: ESTree.BlockStatement): boolean => {
  const { parent } = node;

  if (parent.type === "IfStatement")
    return parent.consequent === node || parent.alternate === node;

  return isDirectlyControlledParent(parent) && parent.body === node;
};

const isCompactableBlock = (
  sourceCode: SourceCode,
  node: ESTree.BlockStatement,
): boolean => {
  const [statement] = node.body;

  return (
    node.body.length === 1 &&
    statement !== undefined &&
    compactableStatementTypes.has(statement.type) &&
    isDirectlyControlledBlock(node) &&
    sourceCode.getCommentsInside(node.parent).length === 0
  );
};

const getReplacement = (
  sourceCode: SourceCode,
  node: ESTree.BlockStatement,
  lineWidth: number,
): Replacement | undefined => {
  const [statement] = node.body;

  if (statement === undefined) return undefined;

  const { text } = sourceCode;
  const replacementStart = getReplacementStart(text, node.start);
  const headerStart = getHeaderStart(sourceCode, node);
  const statementText = sourceCode.getText(statement);
  const statementSuffix = statementText.endsWith(";") ? "" : ";";
  const terminatedStatementText = `${statementText}${statementSuffix}`;
  const inlinePrefix = " ";
  const inlineReplacement = `${inlinePrefix}${terminatedStatementText}`;
  const lineSuffix = text.slice(node.end, getLineEnd(text, node.end));
  const headerLineStart = getLineStart(text, headerStart);
  let prefix = text.slice(headerLineStart, replacementStart);
  let relativeHeaderStart = headerStart - headerLineStart;
  const { parent } = node;

  if (
    parent.type === "IfStatement" &&
    parent.alternate === node &&
    parent.consequent.type === "BlockStatement" &&
    isCompactableBlock(sourceCode, parent.consequent)
  ) {
    const consequentReplacement = getReplacement(
      sourceCode,
      parent.consequent,
      lineWidth,
    );

    if (consequentReplacement !== undefined) {
      const prefixStart = getLineStart(text, consequentReplacement.start);
      const prefixBeforeConsequent = text.slice(
        prefixStart,
        consequentReplacement.start,
      );
      prefix =
        prefixBeforeConsequent +
        consequentReplacement.text +
        text.slice(parent.consequent.end, replacementStart);
      relativeHeaderStart =
        prefixBeforeConsequent.length +
        consequentReplacement.text.length +
        headerStart -
        parent.consequent.end;
    }
  }

  const prefixLineStart = getLineStart(prefix, prefix.length);
  const inlineWidth =
    prefix.length -
    prefixLineStart +
    inlineReplacement.length +
    lineSuffix.length;

  if (
    !hasLineBreak(prefix.slice(relativeHeaderStart)) &&
    !hasLineBreak(statementText) &&
    inlineWidth <= lineWidth
  )
    return {
      prefix: inlinePrefix,
      start: replacementStart,
      suffix: statementSuffix,
      text: inlineReplacement,
    };

  const lineSeparator = prefix.length === prefixLineStart ? "" : "\n";
  const continuationIndent =
    getLineIndent(prefix, relativeHeaderStart) + indentText;
  const statementLastLineStart = getLineStart(
    statementText,
    statementText.length,
  );
  const continuationWidth =
    continuationIndent.length +
    terminatedStatementText.length -
    statementLastLineStart +
    lineSuffix.length;

  if (continuationWidth > lineWidth) return undefined;

  const continuationPrefix = `${lineSeparator}${continuationIndent}`;

  return {
    prefix: continuationPrefix,
    start: replacementStart,
    suffix: statementSuffix,
    text: `${continuationPrefix}${terminatedStatementText}`,
  };
};

export const compactControlStatementsRule: CreateRule = {
  create: (context) => {
    const lineWidth = getLineWidth(context.options);

    return {
      BlockStatement: (node): void => {
        if (!isCompactableBlock(context.sourceCode, node)) return;

        const replacement = getReplacement(context.sourceCode, node, lineWidth);

        if (replacement === undefined) return;

        const [statement] = node.body;

        if (statement === undefined) return;

        context.report({
          fix: (fixer) => [
            fixer.replaceTextRange(
              [replacement.start, statement.start],
              replacement.prefix,
            ),
            fixer.replaceTextRange(
              [statement.end, node.end],
              replacement.suffix,
            ),
          ],
          messageId: compactMessageId,
          node,
        });
      },
    };
  },
  meta: {
    docs: { description: "Compact safe single-statement control blocks." },
    fixable: "code",
    messages,
    schema: lineWidthSchema,
    type: "suggestion",
  },
};
