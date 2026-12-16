/*
 * Resolves built-in globals without trusting shadowed local names, and owns the
 * global methods that mutate the object passed as their first argument.
 * Global-object members and exact const aliases resolve to the same global
 * path; `global` and `globalThis` denote the global object itself.
 * Example: resolves `const g = globalThis; g.Object.defineProperty` to
 * `Object.defineProperty` but rejects a parameter named `Object`.
 */

import type { Context, ESTree, Variable } from "@oxlint/plugins";

import { getExactConstBinding } from "#src/rules/exact-bindings";
import {
  hasLocalDefinition,
  resolveIdentifierVariable,
} from "#src/rules/scope-resolution";
import { getStaticPropertyKey } from "#src/rules/static-property";
import type { StaticPropertyPath } from "#src/rules/static-property";
import { unwrapTransparentExpression } from "#src/rules/transparent-expression";

export interface GlobalReference {
  /**
   * Node whose evaluation reads the last path element: a use-site member, an
   * alias initializer that projects it, or the global identifier itself.
   */
  readonly access: ESTree.Node;
  /** Property path below the global object; empty for the object itself. */
  readonly path: StaticPropertyPath;
}

export interface GlobalMethod {
  readonly methodName: string;
  readonly ownerName: string;
}

/**
 * How a mutating global method can change its first argument's own properties.
 * `prototype` replaces only the inherited chain, so it never redefines an
 * existing own property such as `globalThis.URL`.
 */
export type GlobalMutation = "descriptors" | "key" | "prototype" | "sources";

const globalObjectNames: ReadonlySet<string> = new Set([
  "global",
  "globalThis",
]);
const mutatingMethodTable = {
  Object: {
    assign: "sources",
    defineProperties: "descriptors",
    defineProperty: "key",
    setPrototypeOf: "prototype",
  },
  Reflect: {
    defineProperty: "key",
    deleteProperty: "key",
    set: "key",
    setPrototypeOf: "prototype",
  },
} as const satisfies {
  readonly [Owner in "Object" | "Reflect"]: Partial<
    Readonly<Record<keyof (typeof globalThis)[Owner], GlobalMutation>>
  >;
};
const mutatingMethods: ReadonlyMap<
  string,
  ReadonlyMap<string, GlobalMutation>
> = new Map(
  Object.entries(mutatingMethodTable).map(([owner, methods]) => [
    owner,
    new Map(Object.entries(methods)),
  ]),
);

/** A name denotes the built-in global only when no enclosing scope binds it. */
const isUnshadowedGlobalIdentifier = (
  context: Context,
  identifier: ESTree.IdentifierReference,
): boolean => !hasLocalDefinition(context, identifier, identifier.name);

interface GlobalInspection {
  readonly access: ESTree.Node | undefined;
  readonly path: StaticPropertyPath;
  readonly resolving: ReadonlySet<Variable>;
}

const resolveGlobal = (
  context: Context,
  expression: ESTree.Expression,
  { access, path, resolving }: GlobalInspection,
): GlobalReference | undefined => {
  const unwrapped = unwrapTransparentExpression(expression);
  if (unwrapped.type === "MemberExpression") {
    const property = getStaticPropertyKey(
      unwrapped.property,
      unwrapped.computed,
    );
    return property === undefined || unwrapped.object.type === "Super"
      ? undefined
      : resolveGlobal(context, unwrapped.object, {
          access: access ?? unwrapped,
          path: [property, ...path],
          resolving,
        });
  }
  if (unwrapped.type !== "Identifier") return undefined;
  if (isUnshadowedGlobalIdentifier(context, unwrapped))
    return {
      access: access ?? unwrapped,
      path: globalObjectNames.has(unwrapped.name)
        ? path
        : [unwrapped.name, ...path],
    };

  const variable = resolveIdentifierVariable(context, unwrapped);
  const binding =
    variable === undefined || resolving.has(variable)
      ? undefined
      : getExactConstBinding(variable);
  if (variable === undefined || binding === undefined) return undefined;
  return resolveGlobal(context, binding.initializer, {
    access:
      access ??
      (binding.propertyPath.length > 0 ? binding.initializer : undefined),
    path: [...binding.propertyPath, ...path],
    resolving: new Set([...resolving, variable]),
  });
};

/**
 * Resolve an expression to a path below the unshadowed global object. Const
 * bindings cannot be reassigned, so exact const aliases preserve identity.
 */
export const resolveGlobalReference = (
  context: Context,
  expression: ESTree.Expression | ESTree.Super,
): GlobalReference | undefined =>
  expression.type === "Super"
    ? undefined
    : resolveGlobal(context, expression, {
        access: undefined,
        path: [],
        resolving: new Set(),
      });

export const isGlobalObject = (
  context: Context,
  expression: ESTree.Expression | ESTree.Super,
): boolean => resolveGlobalReference(context, expression)?.path.length === 0;

export const getGlobalName = (
  context: Context,
  expression: ESTree.Expression | ESTree.Super,
): string | undefined => {
  const reference = resolveGlobalReference(context, expression);
  return reference?.path.length === 1 ? reference.path[0] : undefined;
};

const getGlobalMethod = (
  context: Context,
  expression: ESTree.Expression,
): GlobalMethod | undefined => {
  const path = resolveGlobalReference(context, expression)?.path;
  const [ownerName, methodName] = path ?? [];
  return path?.length === 2 &&
    ownerName !== undefined &&
    methodName !== undefined
    ? { methodName, ownerName }
    : undefined;
};

/** Classify a callee that resolves to a mutating built-in global method. */
export const getGlobalMutation = (
  context: Context,
  callee: ESTree.Expression,
): GlobalMutation | undefined => {
  const method = getGlobalMethod(context, callee);
  return method === undefined
    ? undefined
    : mutatingMethods.get(method.ownerName)?.get(method.methodName);
};
