import type { ESTree } from "@oxlint/plugins";

type FunctionNode = ESTree.ArrowFunctionExpression | ESTree.Function;

const isFunctionNode = (node: ESTree.Node): node is FunctionNode =>
  node.type === "ArrowFunctionExpression" ||
  node.type === "FunctionDeclaration" ||
  node.type === "FunctionExpression" ||
  node.type === "TSDeclareFunction" ||
  node.type === "TSEmptyBodyFunctionExpression";

const forbiddenContainerTypes: ReadonlySet<ESTree.Node["type"]> = new Set([
  "AccessorProperty",
  "ArrayExpression",
  "CallExpression",
  "ImportExpression",
  "JSXAttribute",
  "JSXElement",
  "JSXExpressionContainer",
  "JSXFragment",
  "MemberExpression",
  "NewExpression",
  "Property",
  "PropertyDefinition",
  "TSLiteralType",
  "TSSatisfiesExpression",
]);
const moduleSourceParentTypes = [
  "ExportAllDeclaration",
  "ExportNamedDeclaration",
  "ImportDeclaration",
  "ImportExpression",
] as const satisfies readonly ESTree.Node["type"][];
type ModuleSourceParent = Extract<
  ESTree.Node,
  Readonly<{ type: (typeof moduleSourceParentTypes)[number] }>
>;
const moduleSourceParentTypeSet: ReadonlySet<ESTree.Node["type"]> = new Set(
  moduleSourceParentTypes,
);

const hasExactStringAnnotation = (
  annotation: ESTree.TSTypeAnnotation | null | undefined,
): boolean => annotation?.typeAnnotation.type === "TSStringKeyword";

const isExactStringInitializer = (node: ESTree.StringLiteral): boolean => {
  const { parent } = node;

  return (
    parent.type === "VariableDeclarator" &&
    parent.init === node &&
    parent.id.type === "Identifier" &&
    hasExactStringAnnotation(parent.id.typeAnnotation)
  );
};

const isModuleSourceParent = (node: ESTree.Node): node is ModuleSourceParent =>
  moduleSourceParentTypeSet.has(node.type);

const hasExactStringReturnType = (node: FunctionNode): boolean =>
  hasExactStringAnnotation(node.returnType);

const isExactStringReturn = (node: ESTree.StringLiteral): boolean => {
  const { parent } = node;

  if (
    parent.type === "ArrowFunctionExpression" &&
    parent.body === node &&
    hasExactStringReturnType(parent)
  )
    return true;
  if (parent.type !== "ReturnStatement" || parent.argument !== node)
    return false;

  let current: ESTree.Node | null = parent.parent;

  while (current !== null) {
    if (isFunctionNode(current)) return hasExactStringReturnType(current);

    current = current.parent;
  }

  return false;
};

const isExactStringAssertion = (node: ESTree.StringLiteral): boolean => {
  const { parent } = node;

  return (
    (parent.type === "TSAsExpression" || parent.type === "TSTypeAssertion") &&
    parent.expression === node &&
    parent.typeAnnotation.type === "TSStringKeyword"
  );
};

export const isProvablyWidenedString = (node: ESTree.StringLiteral): boolean =>
  isExactStringInitializer(node) ||
  isExactStringReturn(node) ||
  isExactStringAssertion(node);

const isConstAssertion = (node: ESTree.Node): boolean =>
  (node.type === "TSAsExpression" || node.type === "TSTypeAssertion") &&
  node.typeAnnotation.type === "TSTypeReference" &&
  node.typeAnnotation.typeName.type === "Identifier" &&
  node.typeAnnotation.typeName.name === "const";

const isModuleSpecifier = (node: ESTree.StringLiteral): boolean => {
  const { parent } = node;

  if (isModuleSourceParent(parent)) return parent.source === node;

  return (
    parent.type === "TSExternalModuleReference" && parent.expression === node
  );
};

const isForbiddenContainer = (node: ESTree.Node): boolean =>
  forbiddenContainerTypes.has(node.type) ||
  (node.type === "BinaryExpression" && node.operator === "+") ||
  (node.type === "ExpressionStatement" &&
    node.directive !== null &&
    node.directive !== undefined) ||
  isConstAssertion(node);

export const hasForbiddenContext = (node: ESTree.StringLiteral): boolean => {
  if (isModuleSpecifier(node)) return true;

  let current: ESTree.Node | null = node.parent;

  while (current !== null) {
    if (isForbiddenContainer(current)) return true;
    if (isFunctionNode(current)) return false;

    current = current.parent;
  }

  return false;
};
