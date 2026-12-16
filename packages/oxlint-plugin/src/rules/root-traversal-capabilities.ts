// Keep the ported binding analysis and its safety checks under one owner.
/* oxlint-disable eslint/max-lines */
/*
 * Resolves which bindings and expressions denote Node path methods, path
 * namespaces, and URL constructors, accepting a binding only while its
 * capability remains stable.
 * Example: `import { posix } from "node:path"; const { join } = posix;`
 * resolves `join` to a POSIX path method.
 */

import type { Context, ESTree, Variable } from "@oxlint/plugins";

import type {
  IsStableBinding,
  IsStableCapability,
  StableCallArgument,
  StableMemberReceiverCall,
} from "#src/rules/binding-stability";
import { getExactBindingPropertyPath } from "#src/rules/exact-bindings";
import { getGlobalName } from "#src/rules/global-methods";
import { getGlobalUrlOrigin } from "#src/rules/global-url";
import type { GlobalUrlOrigin } from "#src/rules/global-url";
import {
  getPathModuleFlavor,
  getPathMethodName,
} from "#src/rules/root-traversal-static";
import type {
  PathFlavor,
  PathOperation,
} from "#src/rules/root-traversal-static";
import { resolveIdentifierVariable } from "#src/rules/scope-resolution";
import {
  getStaticPropertyKey,
  getStaticValue,
} from "#src/rules/static-property";
import { unwrapTransparentExpression } from "#src/rules/transparent-expression";

const urlModuleSpecifiers: ReadonlySet<string> = new Set(["node:url", "url"]);
const stableNamespaceReceiverNames: ReadonlySet<string> = new Set([
  "URL",
  "URLSearchParams",
  "basename",
  "canParse",
  "dirname",
  "domainToASCII",
  "domainToUnicode",
  "extname",
  "fileURLToPath",
  "format",
  "isAbsolute",
  "join",
  "matchesGlob",
  "normalize",
  "parse",
  "pathToFileURL",
  "relative",
  "resolve",
  "resolveObject",
  "toNamespacedPath",
  "urlToHttpOptions",
]);
type UrlConstructorOrigin = GlobalUrlOrigin | { readonly kind: "module" };
interface UrlConstructorCapability {
  readonly kind: "url-constructor";
  readonly origin: UrlConstructorOrigin;
}

type BindingCapability =
  | ({ readonly kind: "path-method" } & PathOperation)
  | { readonly flavor: PathFlavor; readonly kind: "path-namespace" }
  | UrlConstructorCapability
  | { readonly kind: "url-namespace" };
type NamespaceCapability = Extract<
  BindingCapability,
  { readonly kind: "path-namespace" | "url-namespace" }
>;

type RuleBindings = WeakMap<Variable, BindingCapability>;

const getRequiredModuleSpecifier = (
  context: Context,
  expression: ESTree.Expression,
): string | undefined => {
  const unwrapped = unwrapTransparentExpression(expression);
  if (
    unwrapped.type !== "CallExpression" ||
    getGlobalName(context, unwrapped.callee) !== "require"
  )
    return undefined;

  const [source] = unwrapped.arguments;
  if (source === undefined || source.type === "SpreadElement") return undefined;
  const specifier = getStaticValue(source);
  return typeof specifier === "string" ? specifier : undefined;
};

const getNamespaceCapability = (
  moduleSpecifier: string,
): NamespaceCapability | undefined => {
  const flavor = getPathModuleFlavor(moduleSpecifier);
  if (flavor !== undefined) return { flavor, kind: "path-namespace" };
  if (urlModuleSpecifiers.has(moduleSpecifier))
    return { kind: "url-namespace" };
  return undefined;
};

const getExplicitPathFlavor = (memberName: string): PathFlavor | undefined =>
  memberName === "posix" || memberName === "win32" ? memberName : undefined;

const getNamespaceMemberCapability = (
  namespace: NamespaceCapability,
  memberName: string,
): BindingCapability | undefined => {
  if (namespace.kind === "path-namespace") {
    const methodName = getPathMethodName(memberName);
    if (methodName !== undefined)
      return { flavor: namespace.flavor, kind: "path-method", methodName };

    const flavor = getExplicitPathFlavor(memberName);
    if (flavor !== undefined) return { flavor, kind: "path-namespace" };
  }
  if (namespace.kind === "url-namespace" && memberName === "URL")
    return { kind: "url-constructor", origin: { kind: "module" } };

  return undefined;
};

const getMemberCapability = (
  moduleSpecifier: string,
  memberName: string,
): BindingCapability | undefined => {
  const namespace = getNamespaceCapability(moduleSpecifier);
  if (namespace === undefined) return undefined;

  return memberName === "default"
    ? namespace
    : getNamespaceMemberCapability(namespace, memberName);
};

const getImportEqualsCapability = (
  node: ESTree.TSImportEqualsDeclaration,
): BindingCapability | undefined => {
  if (node.moduleReference.type !== "TSExternalModuleReference")
    return undefined;
  return getNamespaceCapability(node.moduleReference.expression.value);
};

type ResolveIdentifierCapability = (
  node: ESTree.IdentifierReference,
) => BindingCapability | undefined;

export interface BindingState {
  readonly bindings: RuleBindings;
  readonly context: Context;
  readonly isStableBinding: IsStableBinding;
  readonly isStableCapability: IsStableCapability;
}

const stableBindingCapability = (
  state: BindingState,
  variable: Variable,
  capability: BindingCapability,
): BindingCapability | undefined => {
  const { isStableBinding, isStableCapability } = state;
  const isStable =
    capability.kind === "path-namespace" || capability.kind === "url-namespace"
      ? isStableCapability
      : isStableBinding;
  return isStable(variable) ? capability : undefined;
};

const getExpressionCapability = (
  context: Context,
  expression: ESTree.Expression,
  resolveIdentifier: ResolveIdentifierCapability,
): BindingCapability | undefined => {
  const unwrapped = unwrapTransparentExpression(expression);
  const globalUrlOrigin = getGlobalUrlOrigin(context, unwrapped);
  if (globalUrlOrigin !== undefined)
    return { kind: "url-constructor", origin: globalUrlOrigin };
  if (unwrapped.type === "Identifier") return resolveIdentifier(unwrapped);

  const moduleSpecifier = getRequiredModuleSpecifier(context, unwrapped);
  if (moduleSpecifier !== undefined)
    return getNamespaceCapability(moduleSpecifier);
  if (
    unwrapped.type !== "MemberExpression" ||
    unwrapped.property.type === "PrivateIdentifier"
  )
    return undefined;

  const memberName = getStaticPropertyKey(
    unwrapped.property,
    unwrapped.computed,
  );
  if (memberName === undefined) return undefined;
  const object = unwrapTransparentExpression(unwrapped.object);

  const objectCapability = getExpressionCapability(
    context,
    object,
    resolveIdentifier,
  );
  return objectCapability?.kind === "path-namespace" ||
    objectCapability?.kind === "url-namespace"
    ? getNamespaceMemberCapability(objectCapability, memberName)
    : undefined;
};

interface DefinitionCapabilityInspection {
  readonly context: Context;
  readonly definition: Variable["defs"][number];
  readonly resolveIdentifier: ResolveIdentifierCapability;
  readonly variable: Variable;
}

const projectCapability = (
  initial: BindingCapability,
  propertyPath: readonly string[],
): BindingCapability | undefined => {
  let capability: BindingCapability | undefined = initial;
  for (const property of propertyPath) {
    if (
      capability?.kind !== "path-namespace" &&
      capability?.kind !== "url-namespace"
    )
      return undefined;
    capability = getNamespaceMemberCapability(capability, property);
  }
  return capability;
};

const getImportBindingCapability = (
  definition: Variable["defs"][number],
): BindingCapability | undefined => {
  const { node, parent } = definition;
  if (parent?.type !== "ImportDeclaration") return undefined;
  if (
    node.type === "ImportDefaultSpecifier" ||
    node.type === "ImportNamespaceSpecifier"
  )
    return getNamespaceCapability(parent.source.value);
  if (node.type !== "ImportSpecifier") return undefined;
  return getMemberCapability(
    parent.source.value,
    node.imported.type === "Identifier"
      ? node.imported.name
      : node.imported.value,
  );
};

const getDefinitionCapability = ({
  context,
  definition,
  resolveIdentifier,
  variable,
}: DefinitionCapabilityInspection): BindingCapability | undefined => {
  const { node, parent } = definition;
  const imported = getImportBindingCapability(definition);
  if (imported !== undefined) return imported;
  if (node.type === "TSImportEqualsDeclaration")
    return getImportEqualsCapability(node);
  if (
    node.type !== "VariableDeclarator" ||
    node.init === null ||
    parent?.type !== "VariableDeclaration" ||
    parent.kind !== "const"
  )
    return undefined;

  const propertyPath = getExactBindingPropertyPath(node.id, variable.name);
  if (propertyPath === undefined) return undefined;

  const initial = getExpressionCapability(
    context,
    node.init,
    resolveIdentifier,
  );
  return initial === undefined
    ? undefined
    : projectCapability(initial, propertyPath);
};

export const getBindingCapability = (
  state: BindingState,
  node: ESTree.IdentifierReference,
  resolving: ReadonlySet<Variable> = new Set(),
): BindingCapability | undefined => {
  const { bindings, context } = state;
  const variable = resolveIdentifierVariable(context, node);
  if (variable === undefined) return undefined;

  const recordedCapability = bindings.get(variable);
  if (recordedCapability !== undefined)
    return stableBindingCapability(state, variable, recordedCapability);
  if (resolving.has(variable)) return undefined;

  const nestedResolving = new Set([...resolving, variable]);
  const resolveIdentifier: ResolveIdentifierCapability = (identifier) =>
    getBindingCapability(state, identifier, nestedResolving);

  for (const definition of variable.defs) {
    const capability = getDefinitionCapability({
      context,
      definition,
      resolveIdentifier,
      variable,
    });
    if (capability !== undefined) {
      bindings.set(variable, capability);
      return stableBindingCapability(state, variable, capability);
    }
  }

  return undefined;
};

export const getPathNamespaceFlavor = (
  state: BindingState,
  expression: ESTree.Expression,
): PathFlavor | undefined => {
  const resolveIdentifier: ResolveIdentifierCapability = (identifier) =>
    getBindingCapability(state, identifier);
  const capability = getExpressionCapability(
    state.context,
    expression,
    resolveIdentifier,
  );
  return capability?.kind === "path-namespace" ? capability.flavor : undefined;
};

export const getUrlConstructor = (
  state: BindingState,
  callee: ESTree.Expression,
):
  | Extract<BindingCapability, { readonly kind: "url-constructor" }>
  | undefined => {
  const resolveIdentifier: ResolveIdentifierCapability = (identifier) =>
    getBindingCapability(state, identifier);
  const capability = getExpressionCapability(
    state.context,
    callee,
    resolveIdentifier,
  );
  return capability?.kind === "url-constructor" ? capability : undefined;
};

export const receiverCallIsKnownSafe: StableMemberReceiverCall = ({
  callee,
}): boolean => {
  const unwrapped = unwrapTransparentExpression(callee);
  if (
    unwrapped.type !== "MemberExpression" ||
    unwrapped.property.type === "PrivateIdentifier"
  )
    return false;
  const memberName = getStaticPropertyKey(
    unwrapped.property,
    unwrapped.computed,
  );
  return (
    memberName !== undefined && stableNamespaceReceiverNames.has(memberName)
  );
};

export const createCallArgumentSafety =
  (getState: () => BindingState): StableCallArgument =>
  (call) => {
    if (call.type === "NewExpression")
      return getUrlConstructor(getState(), call.callee) !== undefined;

    const callee = unwrapTransparentExpression(call.callee);
    if (callee.type === "Identifier")
      return getBindingCapability(getState(), callee)?.kind === "path-method";
    if (
      callee.type !== "MemberExpression" ||
      callee.property.type === "PrivateIdentifier"
    )
      return false;

    const methodName = getStaticPropertyKey(callee.property, callee.computed);
    return (
      methodName !== undefined &&
      getPathMethodName(methodName) !== undefined &&
      getPathNamespaceFlavor(getState(), callee.object) !== undefined
    );
  };
