/*
 * Tracks when the global `URL` constructor is read and when a module may
 * replace it. A global read is trusted only when every possible replacement
 * runs after it in top-level program order.
 * Example: `new URL("../..", import.meta.url)` is untrusted after
 * `Object.assign(globalThis, patch)`.
 */

import type { Context, ESTree } from "@oxlint/plugins";

import {
  getGlobalMutation,
  isGlobalObject,
  resolveGlobalReference,
} from "#src/rules/global-methods";
import {
  getStaticPropertyKey,
  getStaticValue,
} from "#src/rules/static-property";
import {
  isTransparentExpression,
  unwrapTransparentExpression,
} from "#src/rules/transparent-expression";

export type ExecutionOrder =
  | { readonly kind: "dynamic" }
  | { readonly kind: "program"; readonly start: number };
export interface GlobalUrlOrigin {
  readonly access: ExecutionOrder;
  readonly kind: "global";
}

const dynamicExecutionNodeTypes: ReadonlySet<ESTree.Node["type"]> = new Set([
  "ArrowFunctionExpression",
  "DoWhileStatement",
  "ForInStatement",
  "ForOfStatement",
  "ForStatement",
  "FunctionDeclaration",
  "FunctionExpression",
  "WhileStatement",
]);

export const getExecutionOrder = (node: ESTree.Node): ExecutionOrder => {
  let current = node.parent;
  while (current !== null && current.type !== "Program") {
    if (dynamicExecutionNodeTypes.has(current.type)) return { kind: "dynamic" };
    current = current.parent;
  }
  return { kind: "program", start: node.start };
};

/** Resolve the global `URL` directly, through the global object, or aliased. */
export const getGlobalUrlOrigin = (
  context: Context,
  expression: ESTree.Expression,
): GlobalUrlOrigin | undefined => {
  const reference = resolveGlobalReference(context, expression);
  return reference?.path.length === 1 && reference.path[0] === "URL"
    ? { access: getExecutionOrder(reference.access), kind: "global" }
    : undefined;
};

export const isGlobalUrlAssignmentTarget = (
  context: Context,
  node: ESTree.AssignmentExpression["left"] | ESTree.Expression,
): boolean => {
  if (
    node.type !== "Identifier" &&
    node.type !== "MemberExpression" &&
    !isTransparentExpression(node)
  )
    return false;
  const target = unwrapTransparentExpression(node);
  if (target.type === "Identifier")
    return getGlobalUrlOrigin(context, target) !== undefined;
  if (target.type !== "MemberExpression") return false;

  const property = getStaticPropertyKey(target.property, target.computed);
  return (
    (property === undefined || property === "URL") &&
    isGlobalObject(context, target.object)
  );
};

const propertyMayBeUrl = (expression: ESTree.Expression): boolean => {
  const property = getStaticValue(expression);
  return property === undefined || String(property) === "URL";
};

const objectMayDefineUrl = (expression: ESTree.Expression): boolean => {
  const unwrapped = unwrapTransparentExpression(expression);
  if (unwrapped.type !== "ObjectExpression") return true;
  return unwrapped.properties.some((property) => {
    if (property.type === "SpreadElement") return true;
    const key = getStaticPropertyKey(property.key, property.computed);
    return key === undefined || key === "URL";
  });
};

const argumentMayDefineUrl = (
  argument: ESTree.Argument | undefined,
  mayDefine: (expression: ESTree.Expression) => boolean,
): boolean =>
  argument !== undefined &&
  (argument.type === "SpreadElement" || mayDefine(argument));

export const isGlobalUrlMutationCall = (
  context: Context,
  node: ESTree.CallExpression,
): boolean => {
  const mutation = getGlobalMutation(context, node.callee);
  const [target, property] = node.arguments;
  if (
    mutation === undefined ||
    target === undefined ||
    target.type === "SpreadElement" ||
    !isGlobalObject(context, target)
  )
    return false;

  if (mutation === "sources")
    return node.arguments
      .slice(1)
      .some((source) => argumentMayDefineUrl(source, objectMayDefineUrl));
  if (mutation === "descriptors")
    return argumentMayDefineUrl(property, objectMayDefineUrl);
  return mutation === "key" && argumentMayDefineUrl(property, propertyMayBeUrl);
};

export const globalUrlOriginIsTrusted = (
  origin: GlobalUrlOrigin,
  mutations: readonly ExecutionOrder[],
): boolean => {
  if (origin.access.kind === "dynamic") return mutations.length === 0;
  const { start } = origin.access;
  return mutations.every(
    (mutation) => mutation.kind === "program" && mutation.start > start,
  );
};
