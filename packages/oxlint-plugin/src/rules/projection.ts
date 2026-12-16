/*
 * Walks stable const aliases, static member reads, and object literals to the
 * expression a projection finally reads. Callers interpret that terminal
 * expression, such as a static path or `import.meta.url`.
 * Example: `const paths = { up: "../.." }; paths.up` reaches `"../.."`.
 */

import type { Context, ESTree, Variable } from "@oxlint/plugins";

import type {
  IsStableBinding,
  IsStableProjection,
} from "#src/rules/binding-stability";
import { getExactConstBinding } from "#src/rules/exact-bindings";
import { resolveIdentifierVariable } from "#src/rules/scope-resolution";
import {
  getStaticPropertyKey,
  getStaticValue,
} from "#src/rules/static-property";
import type {
  StaticPropertyPath,
  StaticValue,
} from "#src/rules/static-property";
import { unwrapTransparentExpression } from "#src/rules/transparent-expression";

export interface ProjectionStability {
  readonly context: Context;
  readonly isStableBinding: IsStableBinding;
  readonly isStableProjection: IsStableProjection;
}

/**
 * Interpret the expression reached after all projections. `resolveNested` walks
 * another expression with the same cycle guard and an empty path.
 */
type ProjectionTerminal<Result> = (
  expression: ESTree.Expression,
  propertyPath: StaticPropertyPath,
  resolveNested: (expression: ESTree.Expression) => Result | undefined,
) => Result | undefined;

interface ProjectionWalk<Result> {
  readonly propertyPath: StaticPropertyPath;
  readonly resolving: ReadonlySet<Variable>;
  readonly stability: ProjectionStability;
  readonly terminal: ProjectionTerminal<Result>;
}

const getObjectPropertyValue = (
  expression: ESTree.ObjectExpression,
  propertyName: string,
): ESTree.Expression | undefined => {
  for (const property of expression.properties.toReversed()) {
    if (property.type !== "Property") return undefined;

    const propertyKey = getStaticPropertyKey(property.key, property.computed);
    if (propertyKey === undefined) return undefined;
    if (propertyKey === propertyName)
      return property.kind === "init" && !property.method
        ? property.value
        : undefined;
  }

  return undefined;
};

const walkProjection = <Result>(
  walk: ProjectionWalk<Result>,
  expression: ESTree.Expression,
): Result | undefined => {
  const { propertyPath, resolving, stability, terminal } = walk;
  const unwrapped = unwrapTransparentExpression(expression);
  if (unwrapped.type === "Identifier") {
    const variable = resolveIdentifierVariable(stability.context, unwrapped);
    const binding =
      variable === undefined || resolving.has(variable)
        ? undefined
        : getExactConstBinding(variable);
    const isStable =
      propertyPath.length === 0
        ? stability.isStableBinding
        : stability.isStableProjection;
    return variable === undefined ||
      binding === undefined ||
      !isStable(variable)
      ? undefined
      : walkProjection(
          {
            ...walk,
            propertyPath: [...binding.propertyPath, ...propertyPath],
            resolving: new Set([...resolving, variable]),
          },
          binding.initializer,
        );
  }
  if (unwrapped.type === "MemberExpression") {
    const propertyName = getStaticPropertyKey(
      unwrapped.property,
      unwrapped.computed,
    );
    return propertyName === undefined || unwrapped.object.type === "Super"
      ? undefined
      : walkProjection(
          { ...walk, propertyPath: [propertyName, ...propertyPath] },
          unwrapped.object,
        );
  }
  const [propertyName, ...remainingPath] = propertyPath;
  if (propertyName !== undefined && unwrapped.type === "ObjectExpression") {
    const value = getObjectPropertyValue(unwrapped, propertyName);
    return value === undefined
      ? undefined
      : walkProjection({ ...walk, propertyPath: remainingPath }, value);
  }

  return terminal(unwrapped, propertyPath, (nested) =>
    walkProjection({ ...walk, propertyPath: [] }, nested),
  );
};

const resolveProjection = <Result>(
  stability: ProjectionStability,
  terminal: ProjectionTerminal<Result>,
): ((expression: ESTree.Expression) => Result | undefined) => {
  const resolve = (expression: ESTree.Expression): Result | undefined =>
    walkProjection(
      { propertyPath: [], resolving: new Set(), stability, terminal },
      expression,
    );
  return resolve;
};

const staticValueTerminal: ProjectionTerminal<StaticValue> = (
  expression,
  propertyPath,
  resolveNested,
) =>
  propertyPath.length === 0
    ? getStaticValue(expression, (reference) =>
        reference.type === "Identifier" || reference.type === "MemberExpression"
          ? resolveNested(reference)
          : undefined,
      )
    : undefined;

/** Resolve a statically known string through stable aliases. */
export const createStaticPathResolver = (
  stability: ProjectionStability,
): ((expression: ESTree.Expression) => string | undefined) => {
  const resolveValue = resolveProjection(stability, staticValueTerminal);
  return (expression) => {
    const value = resolveValue(expression);
    return typeof value === "string" ? value : undefined;
  };
};

/** Match `import.meta.<property>` through stable aliases and projections. */
export const createImportMetaMatcher = (
  stability: ProjectionStability,
  property: "dirname" | "url",
): ((expression: ESTree.Expression) => boolean) => {
  const resolve = resolveProjection<true>(stability, (expression, path) =>
    expression.type === "MetaProperty" &&
    expression.meta.name === "import" &&
    expression.property.name === "meta" &&
    path.length === 1 &&
    path[0] === property
      ? true
      : undefined,
  );
  return (expression) => resolve(expression) === true;
};
