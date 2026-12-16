/*
 * Resolves one initialized const binding to its exact source projection.
 * Defaults and rest bindings are deliberately excluded because their source is
 * conditional.
 */

import type { ESTree, Variable } from "@oxlint/plugins";

import { getStaticPropertyKey } from "#src/rules/static-property";

export interface ExactConstBinding {
  readonly initializer: ESTree.Expression;
  readonly propertyPath: readonly string[];
}

export const getExactBindingPropertyPath = (
  pattern: ESTree.BindingPattern,
  bindingName: string,
  propertyPath: readonly string[] = [],
): readonly string[] | undefined => {
  if (pattern.type === "Identifier")
    return pattern.name === bindingName ? propertyPath : undefined;
  if (pattern.type === "AssignmentPattern") return undefined;

  if (pattern.type === "ArrayPattern") {
    for (const [index, element] of pattern.elements.entries())
      if (element !== null && element.type !== "RestElement") {
        const nestedPath = getExactBindingPropertyPath(element, bindingName, [
          ...propertyPath,
          String(index),
        ]);
        if (nestedPath !== undefined) return nestedPath;
      }
    return undefined;
  }

  for (const property of pattern.properties)
    if (property.type !== "RestElement") {
      const propertyName = getStaticPropertyKey(
        property.key,
        property.computed,
      );
      if (propertyName !== undefined) {
        const nestedPath = getExactBindingPropertyPath(
          property.value,
          bindingName,
          [...propertyPath, propertyName],
        );
        if (nestedPath !== undefined) return nestedPath;
      }
    }
  return undefined;
};

export const getExactConstBinding = (
  variable: Variable,
): ExactConstBinding | undefined => {
  let binding: ExactConstBinding | undefined = undefined;
  for (const { node, parent } of variable.defs)
    if (
      node.type === "VariableDeclarator" &&
      node.init !== null &&
      parent?.type === "VariableDeclaration" &&
      parent.kind === "const"
    ) {
      const propertyPath = getExactBindingPropertyPath(node.id, variable.name);
      if (propertyPath === undefined || binding !== undefined) return undefined;
      binding = { initializer: node.init, propertyPath };
    }
  return binding;
};
