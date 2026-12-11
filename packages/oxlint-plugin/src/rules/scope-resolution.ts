/*
 * Resolves lexical bindings from the scope visible at an AST node.
 * Example: resolves the nearest `value` in
 * `function read(value) { return value; }`.
 */

import type { Context, ESTree, Scope, Variable } from "@oxlint/plugins";

export type VariableResolver = (
  identifier: ESTree.IdentifierReference,
) => Variable | undefined;
export type ReferenceIdentifier = Variable["references"][number]["identifier"];

export const resolveScopeVariable = (
  initialScope: Scope | null,
  name: string,
): Variable | undefined => {
  let scope = initialScope;
  while (scope !== null) {
    const variable = scope.set.get(name);
    if (variable !== undefined) return variable;

    scope = scope.upper;
  }

  return undefined;
};

export const resolveIdentifierVariable = (
  context: Context,
  identifier: ReferenceIdentifier,
): Variable | undefined =>
  resolveScopeVariable(
    context.sourceCode.getScope(identifier),
    identifier.name,
  );

export const hasLocalDefinition = (
  context: Context,
  node: ESTree.Node,
  name: string,
): boolean =>
  (resolveScopeVariable(context.sourceCode.getScope(node), name)?.defs.length ??
    0) > 0;
