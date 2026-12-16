/*
 * Splits over-width string literals only when concatenation preserves types
 * and behavior.
 * Example: an over-width `const message: string = "..."` becomes equivalent
 * concatenated lines.
 */

import type { CreateRule, ESTree } from "@oxlint/plugins";

import { getLineWidth, lineWidthSchema } from "#src/rules/line-width";
import {
  hasForbiddenContext,
  isProvablyWidenedString,
} from "#src/rules/string-context";

const indentText = "  ";
const minimumChunkRatio = 0.6;
const notFoundIndex = -1;
const splitMessageId = "split";
const messages = {
  [splitMessageId]: "Split long string literal.",
} as const satisfies Readonly<Record<typeof splitMessageId, string>>;

const exceedsLineWidth = (
  text: string,
  node: ESTree.StringLiteral,
  lineWidth: number,
): boolean => {
  const lineStart = text.lastIndexOf("\n", node.start - 1) + 1;

  return node.end - lineStart > lineWidth;
};

const quoteString = (value: string): string => JSON.stringify(value);

const findPreferredChunkEnd = (
  value: string,
  start: number,
  end: number,
): number => {
  const chunkLength = end - start;
  const minimumEnd =
    start + Math.max(1, Math.floor(chunkLength * minimumChunkRatio));

  for (let index = end - 1; index > minimumEnd; index -= 1) {
    if (/\s/u.test(value[index] ?? "")) return index;
  }

  return end;
};

const getNextChunk = (
  value: string,
  start: number,
  maxLiteralWidth: number,
): string | undefined => {
  let end = start + 1;

  if (quoteString(value.slice(start, end)).length > maxLiteralWidth)
    return undefined;

  let bestEnd = end;

  while (end <= value.length) {
    if (quoteString(value.slice(start, end)).length > maxLiteralWidth) break;

    bestEnd = end;
    end += 1;
  }

  const chunkEnd =
    bestEnd === value.length
      ? bestEnd
      : findPreferredChunkEnd(value, start, bestEnd);

  return value.slice(start, chunkEnd);
};

const splitValue = (
  value: string,
  firstLiteralWidth: number,
  continuationLiteralWidth: number,
): readonly string[] | undefined => {
  const chunks: string[] = [];
  let start = 0;
  let maxLiteralWidth = firstLiteralWidth;

  while (start < value.length) {
    const chunk = getNextChunk(value, start, maxLiteralWidth);

    if (chunk === undefined) return undefined;

    chunks.push(chunk);
    start += chunk.length;
    maxLiteralWidth = continuationLiteralWidth;
  }

  return chunks;
};

const getLineIndent = (text: string, lineStart: number): string => {
  const indentation = /^[\t ]*/u.exec(text.slice(lineStart));

  return indentation?.[0] ?? "";
};

const getReplacement = (
  text: string,
  node: ESTree.StringLiteral,
  lineWidth: number,
): string | undefined => {
  if (node.value.length === 0 || !exceedsLineWidth(text, node, lineWidth))
    return undefined;

  const lineStart = text.lastIndexOf("\n", node.start - 1) + 1;
  const nextLineStart = text.indexOf("\n", node.end);
  const lineEnd = nextLineStart === notFoundIndex ? text.length : nextLineStart;
  const continuationIndent = getLineIndent(text, lineStart) + indentText;
  const firstLiteralWidth = Math.max(
    1,
    lineWidth - (node.start - lineStart + 1) - 2,
  );
  const trailingWidth = lineEnd - node.end;
  const continuationDecorationWidth = Math.max(2, trailingWidth + 1);
  const continuationLiteralWidth = Math.max(
    1,
    lineWidth - continuationIndent.length - continuationDecorationWidth,
  );
  const chunks = splitValue(
    node.value,
    firstLiteralWidth,
    continuationLiteralWidth,
  );

  if (chunks === undefined || chunks.length < 2) return undefined;

  const lines = chunks.map((chunk, index) => {
    const linePrefix = index === 0 ? "" : continuationIndent;
    const operatorSuffix = index === chunks.length - 1 ? "" : " +";

    return linePrefix + quoteString(chunk) + operatorSuffix;
  });

  return `(${lines.join("\n")})`;
};

export const splitLongStringsRule: CreateRule = {
  create: (context) => {
    const lineWidth = getLineWidth(context.options);

    return {
      Literal: (node): void => {
        if (
          typeof node.value !== "string" ||
          !isProvablyWidenedString(node) ||
          hasForbiddenContext(node)
        )
          return;

        const replacement = getReplacement(
          context.sourceCode.text,
          node,
          lineWidth,
        );

        if (replacement === undefined) return;

        context.report({
          fix: (fixer) => fixer.replaceText(node, replacement),
          messageId: splitMessageId,
          node,
        });
      },
    };
  },
  meta: {
    docs: { description: "Split long, provably widened string literals." },
    fixable: "code",
    messages,
    schema: lineWidthSchema,
    type: "suggestion",
  },
};
