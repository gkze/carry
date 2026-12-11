/*
 * Defines expression wrappers that preserve their inner expression's identity
 * during rule analysis.
 * Example: `(value as string)!` unwraps to `value` for identity-sensitive
 * checks.
 */

import type { ESTree } from "@oxlint/plugins";

type TransparentExpression = Extract<
  ESTree.Expression,
  { readonly expression: ESTree.Expression }
>;

const transparentExpressionTypes = [
  "ChainExpression",
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSInstantiationExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
] as const satisfies readonly TransparentExpression["type"][];

const transparentExpressionTypeSet: ReadonlySet<ESTree.Node["type"]> = new Set(
  transparentExpressionTypes,
);

export const isTransparentExpression = (
  node: ESTree.Node,
): node is TransparentExpression => transparentExpressionTypeSet.has(node.type);

export const unwrapTransparentExpression = (
  expression: ESTree.Expression,
): ESTree.Expression => {
  let current = expression;
  while (isTransparentExpression(current)) current = current.expression;
  return current;
};

export function getOutermostTransparentExpression(
  expression: ESTree.Expression,
): ESTree.Expression;
export function getOutermostTransparentExpression(
  node: ESTree.Node,
): ESTree.Node;
export function getOutermostTransparentExpression(
  node: ESTree.Node,
): ESTree.Node {
  let current = node;
  while (
    current.parent !== null &&
    isTransparentExpression(current.parent) &&
    current.parent.expression === current
  )
    current = current.parent;
  return current;
}
