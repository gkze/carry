/** Read runtime edges from TypeScript syntax without evaluating the module. */
import { parse } from "@babel/parser";
import { traverseFast } from "@babel/types";
import type { Node } from "@babel/types";

const staticImport = (node: Node): string | undefined => {
  if (node.type === "ImportDeclaration") {
    if (node.importKind === "type") return;
    if (
      node.specifiers.length > 0 &&
      node.specifiers.every(
        (item) => item.type === "ImportSpecifier" && item.importKind === "type",
      )
    )
      return;
    return node.source.value;
  }
  if (node.type === "ExportNamedDeclaration") {
    if (node.exportKind === "type") return;
    if (
      node.specifiers.length > 0 &&
      node.specifiers.every(
        (item) => item.type === "ExportSpecifier" && item.exportKind === "type",
      )
    )
      return;
    return node.source?.value;
  }
  if (node.type === "ExportAllDeclaration") {
    return node.exportKind === "type" ? undefined : node.source.value;
  }
  if (node.type === "TSImportEqualsDeclaration") {
    const target = node.moduleReference;
    return node.importKind !== "type" &&
      target.type === "TSExternalModuleReference"
      ? target.expression.value
      : undefined;
  }
  return undefined;
};

/** Empty clauses evaluate the module. Type-only clauses disappear. */
export const scanRuntimeImports = (source: string) => {
  const tree = parse(source, { plugins: ["typescript"], sourceType: "module" });
  const specifiers: string[] = [];
  let dynamic = false;
  traverseFast(tree, (node) => {
    if (node.type === "ImportExpression") {
      dynamic = true;
      if (node.source.type === "StringLiteral")
        specifiers.push(node.source.value);
    } else if (
      node.type === "CallExpression" &&
      node.callee.type === "Identifier" &&
      node.callee.name === "require"
    ) {
      const [first] = node.arguments;
      if (first?.type === "StringLiteral") specifiers.push(first.value);
      else dynamic = true;
    } else {
      const specifier = staticImport(node);
      if (specifier !== undefined) specifiers.push(specifier);
    }
  });
  return { dynamic, specifiers };
};
