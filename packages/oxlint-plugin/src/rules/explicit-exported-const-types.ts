// Keep the ported lexical analysis and its safety checks under one owner.
/* oxlint-disable eslint/max-lines */
/*
 * Requires exported TypeScript const bindings to carry explicit, classifiable
 * type evidence.
 * Example: `export const port = 3000;` must declare an explicit `number` type.
 */

import type { Context, CreateRule, ESTree, Variable } from "@oxlint/plugins";

import { unwrapTransparentExpression } from "#src/rules/transparent-expression";

const missingTypeMessageId = "missingType";
const unclassifiableMessageId = "unclassifiable";
const messages = {
  [missingTypeMessageId]:
    "Exported const values need explicit type annotations.",
  [unclassifiableMessageId]:
    "Exported local values must resolve to a classifiable " +
    "top-level declaration.",
} as const satisfies Readonly<
  Record<typeof missingTypeMessageId | typeof unclassifiableMessageId, string>
>;
const typeScriptFilePattern = /\.(?:cts|mts|ts|tsx)$/u;
const terminalExportExpressionTypes: ReadonlySet<ESTree.Expression["type"]> =
  new Set([
    "ArrowFunctionExpression",
    "CallExpression",
    "ClassExpression",
    "FunctionExpression",
    "Literal",
    "NewExpression",
  ]);
type DefaultExportDeclaration = ESTree.ExportDefaultDeclaration["declaration"];
const nonExpressionDefaultExportDeclarationTypes: ReadonlySet<
  DefaultExportDeclaration["type"]
> = new Set([
  "ClassDeclaration",
  "FunctionDeclaration",
  "TSInterfaceDeclaration",
]);

const isDefaultExportExpression = (
  declaration: DefaultExportDeclaration,
): declaration is ESTree.Expression =>
  !nonExpressionDefaultExportDeclarationTypes.has(declaration.type);

const isFunctionInitializer = (
  expression: ESTree.Expression | null,
): boolean => {
  if (expression === null) return false;

  const unwrappedExpression = unwrapTransparentExpression(expression);

  return (
    unwrappedExpression.type === "ArrowFunctionExpression" ||
    unwrappedExpression.type === "FunctionExpression"
  );
};

const isDirectConstAssertion = (
  expression: ESTree.Expression | null,
): boolean =>
  expression?.type === "TSAsExpression" &&
  expression.typeAnnotation.type === "TSTypeReference" &&
  expression.typeAnnotation.typeName.type === "Identifier" &&
  expression.typeAnnotation.typeName.name === "const" &&
  expression.typeAnnotation.typeArguments === null;

type ProgramStatement = ESTree.Program["body"][number];

const getVariableDeclaration = (
  statement: ProgramStatement,
): ESTree.VariableDeclaration | undefined => {
  if (statement.type === "VariableDeclaration") return statement;

  if (statement.type !== "ExportNamedDeclaration") return undefined;

  return statement.declaration?.type === "VariableDeclaration"
    ? statement.declaration
    : undefined;
};

const collectBindingNames = (
  binding: ESTree.BindingPattern,
): readonly string[] => {
  switch (binding.type) {
    case "ArrayPattern": {
      return binding.elements.flatMap((element) =>
        element === null
          ? []
          : collectBindingNames(
              element.type === "RestElement" ? element.argument : element,
            ),
      );
    }
    case "AssignmentPattern": {
      return collectBindingNames(binding.left);
    }
    case "Identifier": {
      return [binding.name];
    }
    case "ObjectPattern": {
      return binding.properties.flatMap((property) =>
        collectBindingNames(
          property.type === "RestElement" ? property.argument : property.value,
        ),
      );
    }
    default: {
      const unhandledBinding: never = binding;

      return unhandledBinding;
    }
  }
};

interface MutableExportDiscovery {
  readonly compoundNodes: ESTree.Expression[];
  readonly exportReferences: ExportReference[];
  readonly exportedNames: Set<string>;
  readonly unclassifiableNodes: ESTree.Node[];
}

const collectNamedExportNames = (
  {
    exportedNames,
    exportReferences,
    unclassifiableNodes,
  }: MutableExportDiscovery,
  statement: ESTree.ExportNamedDeclaration,
): void => {
  if (statement.exportKind === "type") return;

  const declaration = getVariableDeclaration(statement);
  if (declaration?.kind === "const")
    for (const declarator of declaration.declarations)
      for (const name of collectBindingNames(declarator.id))
        exportedNames.add(name);

  if (statement.source === null)
    for (const specifier of statement.specifiers)
      if (
        specifier.exportKind !== "type" &&
        specifier.local.type === "Identifier"
      ) {
        exportedNames.add(specifier.local.name);
        exportReferences.push({
          allowGlobal: false,
          name: specifier.local.name,
          node: specifier.local,
        });
      } else if (specifier.exportKind !== "type")
        unclassifiableNodes.push(specifier.local);
};

interface ExportReference {
  readonly allowGlobal: boolean;
  readonly name: string;
  readonly node: ESTree.Node;
}

const combineExpressionIdentifiers = (
  identifierGroups: readonly (
    | readonly ESTree.IdentifierReference[]
    | undefined
  )[],
): readonly ESTree.IdentifierReference[] | undefined =>
  identifierGroups.some((identifiers) => identifiers === undefined)
    ? undefined
    : identifierGroups.flatMap((identifiers) => identifiers ?? []);

const collectExportExpressionIdentifiers = (
  expression: ESTree.Expression,
): readonly ESTree.IdentifierReference[] | undefined => {
  const unwrappedExpression = unwrapTransparentExpression(expression);

  if (unwrappedExpression.type === "ArrayExpression")
    return combineExpressionIdentifiers(
      unwrappedExpression.elements.map((element) =>
        element === null
          ? []
          : collectExportExpressionIdentifiers(
              element.type === "SpreadElement" ? element.argument : element,
            ),
      ),
    );
  if (unwrappedExpression.type === "Identifier") return [unwrappedExpression];
  if (unwrappedExpression.type === "ObjectExpression")
    return combineExpressionIdentifiers(
      unwrappedExpression.properties.map((property) => {
        if (property.type === "SpreadElement")
          return collectExportExpressionIdentifiers(property.argument);

        const valueIdentifiers = collectExportExpressionIdentifiers(
          property.value,
        );

        if (!property.computed) return valueIdentifiers;
        if (property.key.type === "PrivateIdentifier") return valueIdentifiers;

        return combineExpressionIdentifiers([
          collectExportExpressionIdentifiers(property.key),
          valueIdentifiers,
        ]);
      }),
    );
  if (terminalExportExpressionTypes.has(unwrappedExpression.type)) return [];

  return undefined;
};

const addExportExpression = (
  discovery: MutableExportDiscovery,
  expression: ESTree.Expression,
): void => {
  const identifiers = collectExportExpressionIdentifiers(expression);

  if (identifiers === undefined) {
    discovery.compoundNodes.push(expression);
    return;
  }

  for (const identifier of identifiers) {
    discovery.exportedNames.add(identifier.name);
    discovery.exportReferences.push({
      allowGlobal: true,
      name: identifier.name,
      node: identifier,
    });
  }
};

interface ExportDiscovery {
  readonly compoundNodes: readonly ESTree.Expression[];
  readonly exportReferences: readonly ExportReference[];
  readonly exportedNames: ReadonlySet<string>;
  readonly unclassifiableNodes: readonly ESTree.Node[];
}

const collectExports = (program: ESTree.Program): ExportDiscovery => {
  const compoundNodes: ESTree.Expression[] = [];
  const exportReferences: ExportReference[] = [];
  const exportedNames = new Set<string>();
  const unclassifiableNodes: ESTree.Node[] = [];
  const discovery = {
    compoundNodes,
    exportReferences,
    exportedNames,
    unclassifiableNodes,
  };

  for (const statement of program.body)
    if (statement.type === "ExportDefaultDeclaration") {
      const { declaration } = statement;

      if (isDefaultExportExpression(declaration))
        addExportExpression(discovery, declaration);
    } else if (statement.type === "ExportNamedDeclaration")
      collectNamedExportNames(discovery, statement);
    else if (statement.type === "TSExportAssignment")
      addExportExpression(discovery, statement.expression);

  return {
    compoundNodes,
    exportReferences,
    exportedNames,
    unclassifiableNodes,
  };
};

const hasExplicitTypeEvidence = (
  declarator: ESTree.VariableDeclarator,
): boolean =>
  (declarator.id.typeAnnotation !== null &&
    declarator.id.typeAnnotation !== undefined) ||
  (declarator.id.type === "Identifier" &&
    isFunctionInitializer(declarator.init)) ||
  isDirectConstAssertion(declarator.init);

interface TopLevelBindings {
  readonly names: ReadonlySet<string>;
  readonly untypedConstVariables: ReadonlySet<Variable>;
}

const collectTopLevelBindings = (
  context: Context,
  program: ESTree.Program,
): TopLevelBindings => {
  const bindingNames = new Set<string>();
  const untypedConstVariables = new Set<Variable>();

  for (const statement of program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration" ||
      statement.type === "ExportDefaultDeclaration"
        ? statement.declaration
        : statement;

    if (declaration !== null)
      for (const variable of context.sourceCode.getDeclaredVariables(
        declaration,
      ))
        bindingNames.add(variable.name);

    const variableDeclaration = getVariableDeclaration(statement);

    if (variableDeclaration?.kind === "const")
      for (const variable of variableDeclaration.declarations
        .filter((declarator) => !hasExplicitTypeEvidence(declarator))
        .flatMap((declarator) =>
          context.sourceCode.getDeclaredVariables(declarator),
        ))
        untypedConstVariables.add(variable);
  }

  return { names: bindingNames, untypedConstVariables };
};

const referencesUnclassifiableBinding = (
  context: Context,
  expression: ESTree.Expression,
  untypedConstVariables: ReadonlySet<Variable>,
): boolean =>
  context.sourceCode.scopeManager.scopes.some((scope) =>
    scope.references.some(
      (reference) =>
        reference.identifier.start >= expression.start &&
        reference.identifier.end <= expression.end &&
        (reference.resolved === null
          ? !context.sourceCode.isGlobalReference(reference.identifier)
          : untypedConstVariables.has(reference.resolved)),
    ),
  );

export const explicitExportedConstTypesRule: CreateRule = {
  create: (context) => ({
    Program: (program): void => {
      if (!typeScriptFilePattern.test(context.filename)) return;

      const {
        compoundNodes,
        exportedNames,
        exportReferences,
        unclassifiableNodes,
      } = collectExports(program);
      const topLevelBindings = collectTopLevelBindings(context, program);

      for (const node of unclassifiableNodes)
        context.report({ messageId: unclassifiableMessageId, node });

      for (const node of compoundNodes)
        if (
          referencesUnclassifiableBinding(
            context,
            node,
            topLevelBindings.untypedConstVariables,
          )
        )
          context.report({ messageId: unclassifiableMessageId, node });

      for (const { allowGlobal, name, node } of exportReferences)
        if (
          !topLevelBindings.names.has(name) &&
          !(allowGlobal && context.sourceCode.isGlobalReference(node))
        )
          context.report({ messageId: unclassifiableMessageId, node });

      for (const statement of program.body) {
        const declaration = getVariableDeclaration(statement);

        if (declaration?.kind === "const")
          for (const declarator of declaration.declarations)
            if (
              !hasExplicitTypeEvidence(declarator) &&
              collectBindingNames(declarator.id).some((name) =>
                exportedNames.has(name),
              )
            )
              context.report({
                messageId: missingTypeMessageId,
                node: declarator.id,
              });
      }
    },
  }),
  meta: {
    docs: { description: messages[missingTypeMessageId] },
    messages,
    schema: [],
    type: "problem",
  },
};
