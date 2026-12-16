// Keep the ported lexical analysis and its safety checks under one owner.
/* oxlint-disable eslint/max-lines */
/*
 * Converts eligible non-exported functions to const arrows while preserving
 * lexical semantics.
 * Example: direct-call-only `function read() { return value; }` becomes
 * `const read = () => { return value; };`.
 */

import type {
  Context,
  CreateRule,
  ESTree,
  SourceCode,
  Variable,
} from "@oxlint/plugins";

import { isTransparentExpression } from "#src/rules/transparent-expression";

interface FunctionState {
  hasLexicalHazard: boolean;
  readonly node: ESTree.Function;
}

type ImplementedFunction = ESTree.Function & {
  readonly body: NonNullable<ESTree.Function["body"]>;
};

interface ConstInitializerContext {
  readonly declarator: ESTree.VariableDeclarator;
  readonly topLevel: boolean;
}

interface FunctionTracker {
  readonly enter: (node: ESTree.Function) => void;
  readonly exit: () => FunctionState | undefined;
  readonly markLexicalHazard: () => void;
}

const lastItemIndex = -1;
const convertMessageId = "convert";
const messages = {
  [convertMessageId]: "Convert function to const arrow.",
} as const satisfies Readonly<Record<typeof convertMessageId, string>>;
const exportAncestorTypes: ReadonlySet<ESTree.Node["type"]> = new Set([
  "ExportDefaultDeclaration",
  "ExportNamedDeclaration",
  "TSExportAssignment",
]);
const safeDeclarationContinuationPunctuators: ReadonlySet<string> = new Set([
  ";",
  "{",
  "}",
]);

const createFunctionTracker = (): FunctionTracker => {
  const stack: FunctionState[] = [];

  return {
    enter: (node: ESTree.Function): void => {
      stack.push({ hasLexicalHazard: false, node });
    },
    exit: (): FunctionState | undefined => stack.pop(),
    markLexicalHazard: (): void => {
      const state = stack.at(lastItemIndex);

      if (state !== undefined) state.hasLexicalHazard = true;
    },
  };
};

const unwrapReference = (identifier: ESTree.Node): ESTree.Node => {
  let current: ESTree.Node = identifier;
  let { parent } = current;

  while (
    parent !== null &&
    isTransparentExpression(parent) &&
    parent.expression === current
  ) {
    current = parent;
    ({ parent } = current);
  }

  return current;
};

const isDirectCallReference = (identifier: ESTree.Node): boolean => {
  const reference = unwrapReference(identifier);
  const { parent } = reference;

  return parent?.type === "CallExpression" && parent.callee === reference;
};

const getDeclaredVariable = (
  sourceCode: SourceCode,
  node: ESTree.Node,
  name: string,
): Variable | undefined =>
  sourceCode
    .getDeclaredVariables(node)
    .find((variable) => variable.name === name);

const isWithinExport = (node: ESTree.Node): boolean => {
  let { parent } = node;

  while (parent !== null && parent.type !== "Program") {
    if (exportAncestorTypes.has(parent.type)) return true;

    ({ parent } = parent);
  }

  return false;
};

const hasExportReference = (
  sourceCode: SourceCode,
  node: ESTree.Node,
  name: string,
): boolean =>
  getDeclaredVariable(sourceCode, node, name)?.references.some(
    ({ identifier }) => isWithinExport(identifier),
  ) ?? false;

// A nested call can execute before the declaration despite appearing after it.
const hasDeferredReference = (identifier: ESTree.Node): boolean => {
  let current = identifier.parent;
  while (current !== null && current.type !== "Program") {
    if (
      current.type === "FunctionDeclaration" ||
      current.type === "FunctionExpression" ||
      current.type === "ArrowFunctionExpression"
    )
      return true;
    current = current.parent;
  }
  return false;
};

const hasUnsafeReference = (
  sourceCode: SourceCode,
  declarationNode: ESTree.Node,
  name: string,
): boolean => {
  const variable = getDeclaredVariable(sourceCode, declarationNode, name);

  return (
    variable === undefined ||
    variable.references.some(
      (reference) =>
        !reference.init &&
        (!reference.isReadOnly() ||
          reference.identifier.start < declarationNode.start ||
          (declarationNode.type === "FunctionDeclaration" &&
            hasDeferredReference(reference.identifier)) ||
          !isDirectCallReference(reference.identifier)),
    )
  );
};

const hasDeclarationConflict = (
  program: ESTree.Program,
  name: string,
): boolean =>
  program.body.some(
    (statement) =>
      (statement.type === "TSDeclareFunction" &&
        statement.id?.name === name &&
        statement.body === null) ||
      (statement.type === "TSModuleDeclaration" &&
        statement.id.type === "Identifier" &&
        statement.id.name === name),
  );

const hasThisParameter = (node: ESTree.Function): boolean =>
  node.params.some(
    (parameter) => parameter.type === "Identifier" && parameter.name === "this",
  );

const hasUnsafeComments = (
  sourceCode: SourceCode,
  node: ESTree.Function,
): boolean => {
  if (
    sourceCode.getCommentsBefore(node).length > 0 ||
    sourceCode.getCommentsAfter(node).length > 0
  )
    return true;

  const { body } = node;

  return (
    body !== null &&
    sourceCode
      .getCommentsInside(node)
      .some((comment) => comment.start < body.start || comment.end > body.end)
  );
};

const hasSafeDeclarationTerminator = (
  sourceCode: SourceCode,
  node: ESTree.Function,
): boolean => {
  const nextToken = sourceCode.getTokenAfter(node);

  if (nextToken === null) return true;
  if (nextToken.value === "as" || nextToken.value === "satisfies") return false;
  if (nextToken.type !== "Punctuator")
    return (
      nextToken.type !== "RegularExpression" && nextToken.type !== "Template"
    );

  return safeDeclarationContinuationPunctuators.has(nextToken.value);
};

const collectExportedNames = (program: ESTree.Program): ReadonlySet<string> => {
  const names = new Set<string>();

  for (const statement of program.body) {
    if (
      statement.type === "ExportNamedDeclaration" &&
      statement.source === null
    )
      for (const specifier of statement.specifiers)
        if (specifier.local.type === "Identifier")
          names.add(specifier.local.name);
    if (
      statement.type === "ExportDefaultDeclaration" &&
      statement.declaration.type === "Identifier"
    )
      names.add(statement.declaration.name);
    if (
      statement.type === "TSExportAssignment" &&
      statement.expression.type === "Identifier"
    )
      names.add(statement.expression.name);
  }

  return names;
};

const getTopLevelProgram = (
  node: ESTree.Function,
): ESTree.Program | undefined => {
  const { parent } = node;

  if (parent.type === "Program") return parent;
  if (
    (parent.type === "ExportDefaultDeclaration" ||
      parent.type === "ExportNamedDeclaration") &&
    parent.parent.type === "Program"
  )
    return parent.parent;

  return undefined;
};

const isImplementedFunction = (
  node: ESTree.Function,
): node is ImplementedFunction => node.body !== null;

const isSafeImplementedFunction = (
  sourceCode: SourceCode,
  node: ESTree.Function,
  state: FunctionState | undefined,
): node is ImplementedFunction =>
  state?.node === node &&
  !state.hasLexicalHazard &&
  isImplementedFunction(node) &&
  !node.generator &&
  !hasThisParameter(node) &&
  !hasUnsafeComments(sourceCode, node);

const getArrowSignatureText = (
  sourceCode: SourceCode,
  node: ImplementedFunction,
  signatureStart: number,
): string => {
  const { body, typeParameters } = node;

  let signatureText = sourceCode.text.slice(signatureStart, body.start);

  if (
    typeParameters?.params.length === 1 &&
    sourceCode.text[typeParameters.end - 2] !== ","
  ) {
    const insertionIndex = typeParameters.end - signatureStart - 1;

    const head = signatureText.slice(0, insertionIndex);
    const tail = signatureText.slice(insertionIndex);

    signatureText = `${head},${tail}`;
  }

  return signatureText.trim();
};

const buildDeclarationPrefix = (
  sourceCode: SourceCode,
  node: ImplementedFunction,
  name: string,
): string => {
  const signatureText = getArrowSignatureText(
    sourceCode,
    node,
    node.id?.end ?? node.start,
  );
  const asyncText = node.async ? "async " : "";

  return `const ${name} = ${asyncText}${signatureText} => `;
};

const getConstInitializer = (
  node: ESTree.Function,
): ConstInitializerContext | undefined => {
  const declarator = node.parent;

  if (
    declarator.type !== "VariableDeclarator" ||
    declarator.init !== node ||
    declarator.id.type !== "Identifier"
  )
    return undefined;

  const declaration = declarator.parent;

  if (
    declaration.type !== "VariableDeclaration" ||
    declaration.kind !== "const"
  )
    return undefined;

  const container = declaration.parent;

  if (container.type === "ExportNamedDeclaration") return undefined;

  return { declarator, topLevel: container.type === "Program" };
};

const buildExpressionPrefix = (
  sourceCode: SourceCode,
  node: ImplementedFunction,
): string => {
  const functionKeywordStart = sourceCode.text.indexOf("function", node.start);
  const signatureStart = functionKeywordStart + "function".length;
  const signatureText = getArrowSignatureText(sourceCode, node, signatureStart);
  const asyncText = node.async ? "async " : "";

  return `${asyncText}${signatureText} => `;
};

const reportConversion = (
  context: Context,
  node: ImplementedFunction,
  replacementPrefix: string,
): void => {
  context.report({
    fix: (fixer) => [
      fixer.replaceTextRange([node.start, node.body.start], replacementPrefix),
      ...(node.type === "FunctionDeclaration"
        ? [fixer.insertTextAfter(node, ";")]
        : []),
    ],
    messageId: convertMessageId,
    node,
  });
};

export const constArrowFunctionsRule: CreateRule = {
  create: (context) => {
    let exportedNames: ReadonlySet<string> = new Set();
    const tracker = createFunctionTracker();
    const exitFunctionDeclaration = (node: ESTree.Function): void => {
      const state = tracker.exit();
      const program = getTopLevelProgram(node);
      const name = node.id?.name;
      const directlyExported = node.parent.type === "ExportNamedDeclaration";
      const defaultExported = node.parent.type === "ExportDefaultDeclaration";

      if (
        !isSafeImplementedFunction(context.sourceCode, node, state) ||
        !hasSafeDeclarationTerminator(context.sourceCode, node)
      )
        return;
      if (
        program?.sourceType !== "module" ||
        name === undefined ||
        defaultExported
      )
        return;
      const exported =
        directlyExported ||
        exportedNames.has(name) ||
        hasExportReference(context.sourceCode, node, name);

      if (exported) return;
      if (
        hasDeclarationConflict(program, name) ||
        hasUnsafeReference(context.sourceCode, node, name)
      )
        return;

      reportConversion(
        context,
        node,
        buildDeclarationPrefix(context.sourceCode, node, name),
      );
    };
    const exitFunctionExpression = (node: ESTree.Function): void => {
      const state = tracker.exit();
      const initializer = getConstInitializer(node);

      if (
        !isSafeImplementedFunction(context.sourceCode, node, state) ||
        node.id !== null ||
        initializer === undefined
      )
        return;

      const { declarator } = initializer;
      const name =
        declarator.id.type === "Identifier" ? declarator.id.name : undefined;

      if (name === undefined) return;
      const hasTopLevelExportName =
        initializer.topLevel && exportedNames.has(name);
      const exported =
        hasTopLevelExportName ||
        hasExportReference(context.sourceCode, declarator, name);

      if (exported) return;
      if (hasUnsafeReference(context.sourceCode, declarator, name)) return;

      reportConversion(
        context,
        node,
        buildExpressionPrefix(context.sourceCode, node),
      );
    };

    return {
      FunctionDeclaration: tracker.enter,
      "FunctionDeclaration:exit": exitFunctionDeclaration,
      FunctionExpression: tracker.enter,
      "FunctionExpression:exit": exitFunctionExpression,
      Identifier: (node): void => {
        if (node.name === "arguments") tracker.markLexicalHazard();
      },
      MetaProperty: (node): void => {
        if (node.meta.name === "new" && node.property.name === "target")
          tracker.markLexicalHazard();
      },
      Program: (program): void => {
        exportedNames = collectExportedNames(program);
      },
      Super: tracker.markLexicalHazard,
      TSThisType: tracker.markLexicalHazard,
      ThisExpression: tracker.markLexicalHazard,
    };
  },
  meta: {
    docs: { description: "Convert safe functions to const arrows." },
    fixable: "code",
    messages,
    schema: [],
    type: "suggestion",
  },
};
