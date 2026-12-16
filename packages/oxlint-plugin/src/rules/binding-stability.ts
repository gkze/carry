// Keep the ported lexical analysis and its safety checks under one owner.
/* oxlint-disable eslint/max-lines */
/*
 * Determines whether bindings, capabilities, and aggregate projections remain
 * immutable.
 * Capability stability permits known receiver calls; projection stability
 * rejects receiver calls.
 * Example: `Object.assign(paths, update)` makes a prior
 * `const paths = { root: "../.." }` unstable.
 */

import type { Context, ESTree, Variable } from "@oxlint/plugins";

import { getGlobalMutation } from "#src/rules/global-methods";
import { resolveIdentifierVariable } from "#src/rules/scope-resolution";
import type { ReferenceIdentifier } from "#src/rules/scope-resolution";
import { isTransparentExpression } from "#src/rules/transparent-expression";

const lastItemIndex = -1;

type StabilityKind = "binding" | "capability" | "projection";

interface StabilityInspector<Kind extends StabilityKind> {
  (variable: Variable): boolean;
  readonly stabilityKind: Kind;
}

export type IsStableBinding = StabilityInspector<StabilityKind>;
export type IsStableCapability = StabilityInspector<
  "capability" | "projection"
>;
export type IsStableProjection = StabilityInspector<"projection">;
type VariableStabilityPredicate = (variable: Variable) => boolean;
export type StableMemberReceiverCall = (
  call: ESTree.CallExpression | ESTree.NewExpression,
) => boolean;
export type StableCallArgument = (
  call: ESTree.CallExpression | ESTree.NewExpression,
) => boolean;

interface MemberReference {
  readonly expression: ESTree.Node;
  readonly hasMember: boolean;
}

const getParentMemberReference = (
  expression: ESTree.Node,
): MemberReference | undefined => {
  const { parent } = expression;
  if (parent === null) return undefined;
  if (isTransparentExpression(parent) && parent.expression === expression)
    return { expression: parent, hasMember: false };
  return parent.type === "MemberExpression" && parent.object === expression
    ? { expression: parent, hasMember: true }
    : undefined;
};

const getMemberReference = (
  identifier: ReferenceIdentifier,
): MemberReference => {
  let hasMember = false;
  let expression: ESTree.Node = identifier;
  let parentReference = getParentMemberReference(expression);
  while (parentReference !== undefined) {
    const { expression: parentExpression, hasMember: parentHasMember } =
      parentReference;
    hasMember ||= parentHasMember;
    expression = parentExpression;
    parentReference = getParentMemberReference(expression);
  }

  return { expression, hasMember };
};

/*
 * Every mutating global method, including prototype replacement, makes its
 * first argument's projections unstable.
 */
const isMutationCallTarget = (
  context: Context,
  identifier: ReferenceIdentifier,
): boolean => {
  const { expression: target } = getMemberReference(identifier);
  const call = target.parent;
  return (
    call?.type === "CallExpression" &&
    call.arguments[0] === target &&
    getGlobalMutation(context, call.callee) !== undefined
  );
};

const getMemberRootIdentifier = (
  member: ESTree.MemberExpression,
): ReferenceIdentifier | undefined => {
  let { object } = member;
  while (object.type === "MemberExpression") {
    const { object: nestedObject } = object;
    object = nestedObject;
  }
  return object.type === "Identifier" ? object : undefined;
};

interface ForwardedReferenceValue {
  readonly embedded: boolean;
  readonly value: ESTree.Node;
}

interface ReferenceValue extends MemberReference, ForwardedReferenceValue {}

const getEmbeddedReferenceValue = (
  value: ESTree.Node,
  parent: ESTree.Node,
): ESTree.Node | undefined => {
  if (
    parent.type === "Property" &&
    parent.value === value &&
    parent.parent.type === "ObjectExpression"
  )
    return parent.parent;
  if (
    parent.type === "SpreadElement" &&
    parent.argument === value &&
    (parent.parent.type === "ArrayExpression" ||
      parent.parent.type === "ObjectExpression")
  )
    return parent.parent;
  if (
    (parent.type === "PropertyDefinition" ||
      parent.type === "TSAbstractPropertyDefinition" ||
      parent.type === "AccessorProperty" ||
      parent.type === "TSAbstractAccessorProperty") &&
    parent.value === value
  )
    return parent;
  return parent.type === "ArrayExpression" ? parent : undefined;
};

const parentForwardsReferenceValue = (
  value: ESTree.Node,
  parent: ESTree.Node,
): boolean =>
  (parent.type === "AwaitExpression" && parent.argument === value) ||
  (parent.type === "ConditionalExpression" &&
    (parent.consequent === value || parent.alternate === value)) ||
  (parent.type === "LogicalExpression" &&
    (parent.left === value || parent.right === value)) ||
  (parent.type === "SequenceExpression" &&
    parent.expressions.at(lastItemIndex) === value);

const getForwardedReferenceValue = (
  value: ESTree.Node,
): ForwardedReferenceValue | undefined => {
  const { parent } = value;
  if (parent === null) return undefined;
  if (isTransparentExpression(parent) && parent.expression === value)
    return { embedded: false, value: parent };
  const embeddedValue = getEmbeddedReferenceValue(value, parent);
  if (embeddedValue !== undefined)
    return { embedded: true, value: embeddedValue };
  return parentForwardsReferenceValue(value, parent)
    ? { embedded: false, value: parent }
    : undefined;
};

const getReferenceValue = (identifier: ReferenceIdentifier): ReferenceValue => {
  const reference = getMemberReference(identifier);
  let embedded = false;
  let value = reference.expression;
  let forwarded = getForwardedReferenceValue(value);
  while (forwarded !== undefined) {
    const { embedded: forwardedEmbedded, value: forwardedValue } = forwarded;
    embedded ||= forwardedEmbedded;
    value = forwardedValue;
    forwarded = getForwardedReferenceValue(value);
  }

  return { ...reference, embedded, value };
};

const resolveAssignmentTarget = (
  context: Context,
  target: ESTree.AssignmentTarget,
): Variable | undefined => {
  if (target.type === "Identifier")
    return resolveIdentifierVariable(context, target);
  if (target.type !== "MemberExpression") return undefined;
  const root = getMemberRootIdentifier(target);
  return root === undefined
    ? undefined
    : resolveIdentifierVariable(context, root);
};

interface AliasTargets {
  readonly aliases: readonly Variable[];
  readonly iteratedAliases: readonly Variable[];
}

const getAliasTargets = (
  context: Context,
  value: ESTree.Node,
): AliasTargets | undefined => {
  const { parent } = value;
  if (
    parent?.type === "VariableDeclarator" &&
    parent.init === value &&
    parent.parent.type === "VariableDeclaration"
  )
    return {
      aliases: context.sourceCode.getDeclaredVariables(parent),
      iteratedAliases: [],
    };

  if (parent?.type === "AssignmentExpression" && parent.right === value) {
    const variable = resolveAssignmentTarget(context, parent.left);
    return {
      aliases: variable === undefined ? [] : [variable],
      iteratedAliases: [],
    };
  }
  if (parent?.type === "ForOfStatement" && parent.right === value) {
    const iteratedAliases =
      parent.left.type === "VariableDeclaration"
        ? context.sourceCode.getDeclaredVariables(parent.left)
        : [resolveAssignmentTarget(context, parent.left)].filter(
            (variable): variable is Variable => variable !== undefined,
          );
    return { aliases: [], iteratedAliases };
  }
  return undefined;
};

interface ReferenceFlow extends AliasTargets, ReferenceValue {
  readonly projectionIsStable: boolean;
}

const getMemberReceiverCall = ({
  expression,
  hasMember,
}: MemberReference):
  | ESTree.CallExpression
  | ESTree.NewExpression
  | undefined => {
  const call = expression.parent;
  return hasMember &&
    (call?.type === "CallExpression" || call?.type === "NewExpression") &&
    call.callee === expression
    ? call
    : undefined;
};

const getCallArgumentEscape = (
  reference: ReferenceValue,
): ESTree.CallExpression | ESTree.NewExpression | undefined => {
  let argumentValue = reference.value;
  if (
    argumentValue.parent?.type === "SpreadElement" &&
    argumentValue.parent.argument === argumentValue
  )
    argumentValue = argumentValue.parent;
  const argumentCall = argumentValue.parent;
  return (argumentCall?.type === "CallExpression" ||
    argumentCall?.type === "NewExpression") &&
    argumentCall.arguments.some((argument) => argument === argumentValue)
    ? argumentCall
    : undefined;
};

const isControlEscape = ({ value }: ReferenceValue): boolean => {
  const { parent } = value;
  return (
    (parent?.type === "ReturnStatement" && parent.argument === value) ||
    (parent?.type === "ThrowStatement" && parent.argument === value) ||
    (parent?.type === "YieldExpression" && parent.argument === value) ||
    (parent?.type === "ArrowFunctionExpression" && parent.body === value)
  );
};

const isExternalProjectionEscape = ({ value }: ReferenceValue): boolean => {
  const { parent } = value;
  if (parent === null) return false;
  if (
    (parent.type === "ExportDefaultDeclaration" &&
      parent.declaration === value) ||
    (parent.type === "ExportSpecifier" && parent.local === value) ||
    (parent.type === "JSXExpressionContainer" && parent.expression === value) ||
    (parent.type === "JSXSpreadAttribute" && parent.argument === value) ||
    (parent.type === "JSXSpreadChild" && parent.expression === value) ||
    (parent.type === "TaggedTemplateExpression" && parent.tag === value) ||
    (parent.type === "TSExportAssignment" && parent.expression === value)
  )
    return true;
  return (
    parent.type === "TemplateLiteral" &&
    parent.parent.type === "TaggedTemplateExpression" &&
    parent.parent.quasi === parent
  );
};

const unaliasedProjectionIsStable = (
  reference: ReferenceValue,
  callArgumentIsKnownSafe: StableCallArgument,
): boolean => {
  const argumentCall = getCallArgumentEscape(reference);
  if (
    (!reference.hasMember &&
      argumentCall !== undefined &&
      !callArgumentIsKnownSafe(argumentCall)) ||
    getMemberReceiverCall(reference) !== undefined ||
    isControlEscape(reference) ||
    isExternalProjectionEscape(reference)
  )
    return false;
  const { parent } = reference.value;
  return (
    !reference.embedded &&
    !(parent?.type === "AssignmentPattern" && parent.right === reference.value)
  );
};

const unaliasedCapabilityIsStable = (
  reference: ReferenceValue,
  receiverCallIsKnownSafe: StableMemberReceiverCall,
): boolean => {
  const receiverCall = getMemberReceiverCall(reference);
  if (
    getCallArgumentEscape(reference) !== undefined ||
    (receiverCall !== undefined && !receiverCallIsKnownSafe(receiverCall)) ||
    isControlEscape(reference) ||
    isExternalProjectionEscape(reference)
  )
    return false;
  const { parent } = reference.value;
  return (
    !reference.embedded &&
    !(parent?.type === "AssignmentPattern" && parent.right === reference.value)
  );
};

const getReferenceFlow = (
  context: Context,
  identifier: ReferenceIdentifier,
): ReferenceFlow => {
  const reference = getReferenceValue(identifier);
  const targets = getAliasTargets(context, reference.value);
  if (targets !== undefined)
    return {
      ...reference,
      ...targets,
      projectionIsStable:
        targets.aliases.length + targets.iteratedAliases.length > 0,
    };
  return {
    ...reference,
    aliases: [],
    iteratedAliases: [],
    projectionIsStable: unaliasedProjectionIsStable(reference, () => false),
  };
};

const isMutatedMemberReference = (identifier: ReferenceIdentifier): boolean => {
  const { expression, hasMember } = getMemberReference(identifier);
  if (!hasMember || expression.parent === null) return false;
  const { parent } = expression;
  return (
    (parent.type === "AssignmentExpression" && parent.left === expression) ||
    (parent.type === "UpdateExpression" && parent.argument === expression) ||
    (parent.type === "UnaryExpression" &&
      parent.operator === "delete" &&
      parent.argument === expression)
  );
};

export const variableHasStableValue = (variable: Variable): boolean =>
  variable.references.every(
    (reference) =>
      reference.init ||
      (reference.isReadOnly() &&
        !isMutatedMemberReference(reference.identifier)),
  );

const isExportDeclaration = (node: ESTree.Node | null): boolean =>
  node?.type === "ExportDefaultDeclaration" ||
  node?.type === "ExportNamedDeclaration";

const variableIsNotExported = (variable: Variable): boolean =>
  !variable.defs.some(
    ({ type, node, parent }) =>
      (type === "ClassName" ||
        type === "FunctionName" ||
        type === "Variable") &&
      (isExportDeclaration(node.parent) ||
        (parent !== null &&
          (isExportDeclaration(parent) || isExportDeclaration(parent.parent)))),
  );

type ReferenceIsStable = (reference: ReferenceFlow) => boolean;

interface StabilityInspectionOptions {
  readonly inspectIteratedAliases: boolean;
  readonly referenceIsStable: ReferenceIsStable;
  readonly variableIsStable: VariableStabilityPredicate;
}

const createStabilityInspector = <Kind extends StabilityKind>(
  context: Context,
  stabilityKind: Kind,
  {
    inspectIteratedAliases,
    referenceIsStable,
    variableIsStable,
  }: StabilityInspectionOptions,
): StabilityInspector<Kind> => {
  const activeVariables = new WeakSet<Variable>();
  const cache = new WeakMap<Variable, boolean>();
  const activeShallowVariables = new WeakSet<Variable>();
  const shallowCache = new WeakMap<Variable, boolean>();
  const inspectStable = function inspectStable(
    variable: Variable,
    resolving: ReadonlySet<Variable>,
    shallow: boolean,
  ): boolean {
    const selectedCache = shallow ? shallowCache : cache;
    const selectedActiveVariables = shallow
      ? activeShallowVariables
      : activeVariables;
    const cached = selectedCache.get(variable);
    if (cached !== undefined) return cached;
    if (resolving.has(variable) || selectedActiveVariables.has(variable))
      return true;

    const nestedResolving = new Set([...resolving, variable]);
    selectedActiveVariables.add(variable);
    try {
      const referenceFlowIsStable = (
        identifier: ReferenceIdentifier,
        reference: ReferenceFlow,
      ): boolean => {
        if (isMutationCallTarget(context, identifier)) return false;
        if (shallow)
          return reference.hasMember
            ? getMemberReceiverCall(reference) === undefined
            : reference.projectionIsStable &&
                reference.aliases.every((alias) =>
                  inspectStable(alias, nestedResolving, true),
                ) &&
                reference.iteratedAliases.every((alias) =>
                  inspectStable(alias, nestedResolving, true),
                );

        return (
          referenceIsStable(reference) &&
          reference.aliases.every((alias) =>
            inspectStable(alias, nestedResolving, false),
          ) &&
          (!inspectIteratedAliases ||
            reference.iteratedAliases.every((alias) =>
              inspectStable(alias, nestedResolving, true),
            ))
        );
      };
      const stable =
        (shallow || variableIsStable(variable)) &&
        variableHasStableValue(variable) &&
        variable.references.every(({ identifier }) =>
          referenceFlowIsStable(
            identifier,
            getReferenceFlow(context, identifier),
          ),
        );
      selectedCache.set(variable, stable);
      return stable;
    } finally {
      selectedActiveVariables.delete(variable);
    }
  };
  return Object.assign(
    (variable: Variable): boolean => inspectStable(variable, new Set(), false),
    { stabilityKind },
  );
};

export const createBindingStabilityInspector = (
  context: Context,
): IsStableBinding =>
  createStabilityInspector(context, "binding", {
    inspectIteratedAliases: false,
    referenceIsStable: () => true,
    variableIsStable: () => true,
  });

export const createCapabilityStabilityInspector = (
  context: Context,
  receiverCallIsKnownSafe: StableMemberReceiverCall,
): IsStableCapability =>
  createStabilityInspector(context, "capability", {
    inspectIteratedAliases: true,
    referenceIsStable: (reference) =>
      unaliasedCapabilityIsStable(reference, receiverCallIsKnownSafe),
    variableIsStable: variableIsNotExported,
  });

export const createProjectionStabilityInspector = (
  context: Context,
  callArgumentIsKnownSafe: StableCallArgument = () => false,
): IsStableProjection =>
  createStabilityInspector(context, "projection", {
    inspectIteratedAliases: true,
    referenceIsStable: (reference) =>
      reference.projectionIsStable ||
      unaliasedProjectionIsStable(reference, callArgumentIsKnownSafe),
    variableIsStable: variableIsNotExported,
  });
