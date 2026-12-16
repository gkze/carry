/*
 * Evaluates statically known string and number expressions. Property keys use
 * the evaluator directly; path analysis supplies a reference resolver for
 * identifiers and member projections.
 * Example: resolves `object["pay" + "load"]` to the key `"payload"`.
 */

import type { ESTree } from "@oxlint/plugins";

import { isTransparentExpression } from "#src/rules/transparent-expression";

export type StaticPropertyKey = string;
export type StaticPropertyPath = readonly StaticPropertyKey[];
export type StaticValue = number | string;
/** Resolves a leaf expression that is not itself literal syntax. */
export type StaticReferenceResolver = (
  node: ESTree.PropertyKey,
) => StaticValue | undefined;

const getStaticLiteralValue = (
  literal: Extract<ESTree.PropertyKey, Readonly<{ type: "Literal" }>>,
): StaticValue | undefined =>
  typeof literal.value === "number" || typeof literal.value === "string"
    ? literal.value
    : undefined;

const getStaticBinaryValue = (
  binary: Extract<ESTree.PropertyKey, Readonly<{ type: "BinaryExpression" }>>,
  resolve: StaticReferenceResolver,
): StaticValue | undefined => {
  if (binary.operator !== "+") return undefined;

  const left = resolve(binary.left);
  const right = resolve(binary.right);
  if (left === undefined || right === undefined) return undefined;
  return typeof left === "number" && typeof right === "number"
    ? left + right
    : String(left) + String(right);
};

const getStaticUnaryValue = (
  unary: ESTree.UnaryExpression,
): number | undefined => {
  if (unary.operator !== "+" && unary.operator !== "-") return undefined;
  if (
    unary.argument.type !== "Literal" ||
    typeof unary.argument.value !== "number"
  )
    return undefined;

  return unary.operator === "-" ? -unary.argument.value : unary.argument.value;
};

const getStaticTemplateValue = (
  template: ESTree.TemplateLiteral,
  resolve: StaticReferenceResolver,
): string | undefined => {
  let value =
    template.quasis[0]?.value.cooked ?? template.quasis[0]?.value.raw ?? "";
  for (const [index, expression] of template.expressions.entries()) {
    const substitution = resolve(expression);
    if (substitution === undefined) return undefined;

    const quasi = template.quasis[index + 1];
    value +=
      String(substitution) + (quasi?.value.cooked ?? quasi?.value.raw ?? "");
  }
  return value;
};

/**
 * Evaluate JavaScript `+`, template, and numeric sign semantics. Any other leaf
 * is delegated to `resolveReference`, which declines by default.
 */
export const getStaticValue = (
  node: ESTree.PropertyKey,
  resolveReference?: StaticReferenceResolver,
): StaticValue | undefined => {
  const resolve: StaticReferenceResolver = (nested) =>
    getStaticValue(nested, resolveReference);
  if (isTransparentExpression(node)) return resolve(node.expression);

  if (node.type === "Literal") return getStaticLiteralValue(node);
  if (node.type === "TemplateLiteral")
    return getStaticTemplateValue(node, resolve);
  if (node.type === "BinaryExpression")
    return getStaticBinaryValue(node, resolve);
  return node.type === "UnaryExpression"
    ? getStaticUnaryValue(node)
    : resolveReference?.(node);
};

export const getStaticPropertyKey = (
  property: ESTree.PropertyKey,
  computed: boolean,
): StaticPropertyKey | undefined => {
  if (!computed && property.type === "Identifier") return property.name;

  const staticValue = getStaticValue(property);
  return staticValue === undefined ? undefined : String(staticValue);
};
