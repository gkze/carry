/*
 * Reports static relative traversal that derives a repository root through
 * recognized Node path and URL bindings.
 * Example: in `/repo/packages/a/src/x.ts`, reports
 * `new URL("../../../", import.meta.url)` but permits `new URL("../",
 * import.meta.url)`.
 */

import type { Context, CreateRule, ESTree } from "@oxlint/plugins";

import {
  createBindingStabilityInspector,
  createCapabilityStabilityInspector,
  createProjectionStabilityInspector,
} from "#src/rules/binding-stability";
import {
  getExecutionOrder,
  globalUrlOriginIsTrusted,
  isGlobalUrlAssignmentTarget,
  isGlobalUrlMutationCall,
} from "#src/rules/global-url";
import type { ExecutionOrder, GlobalUrlOrigin } from "#src/rules/global-url";
import {
  createImportMetaMatcher,
  createStaticPathResolver,
} from "#src/rules/projection";
import { createTraversalLocator } from "#src/rules/repository-boundary";
import type { TraversalLocation } from "#src/rules/repository-boundary";
import {
  createCallArgumentSafety,
  getBindingCapability,
  getPathNamespaceFlavor,
  getUrlConstructor,
  receiverCallIsKnownSafe,
} from "#src/rules/root-traversal-capabilities";
import type { BindingState } from "#src/rules/root-traversal-capabilities";
import {
  getPathMethodName,
  getStaticArgumentSuffix,
  isHardcodedRootTraversal,
} from "#src/rules/root-traversal-static";
import type { PathOperation } from "#src/rules/root-traversal-static";
import { getStaticPropertyKey } from "#src/rules/static-property";
import { unwrapTransparentExpression } from "#src/rules/transparent-expression";

const forbiddenMessageId = "forbidden";
const messages = {
  [forbiddenMessageId]:
    "Hard-coded ancestor traversal must not derive a root; " +
    "locate the root by its .root marker or use an absolute path.",
} as const satisfies Readonly<Record<typeof forbiddenMessageId, string>>;

interface TraversalReporting {
  readonly context: Context;
  readonly isImportMetaDirname: (expression: ESTree.Expression) => boolean;
  readonly locate: (baseIsFileDirectory: boolean) => TraversalLocation;
  readonly resolveStaticPath: (
    expression: ESTree.Expression,
  ) => string | undefined;
}

/*
 * The linted file's directory is the base only for `import.meta.dirname`;
 * other first arguments and process-relative resolution leave it unknown.
 */
const createAncestorCallReporter =
  ({
    context,
    isImportMetaDirname,
    locate,
    resolveStaticPath,
  }: TraversalReporting): ((
    node: ESTree.CallExpression,
    operation: PathOperation,
  ) => void) =>
  (node, operation) => {
    const { paths, startIndex } = getStaticArgumentSuffix(
      node.arguments,
      resolveStaticPath,
    );
    const [base] = node.arguments;
    const baseIsFileDirectory =
      startIndex === 1 &&
      base !== undefined &&
      base.type !== "SpreadElement" &&
      isImportMetaDirname(base);
    if (
      startIndex <= 1 &&
      isHardcodedRootTraversal(paths, {
        location: locate(baseIsFileDirectory),
        operation,
        startsAtFirstArgument: startIndex === 0,
      })
    )
      context.report({ messageId: forbiddenMessageId, node });
  };

export const noHardcodedRootTraversalRule: CreateRule = {
  create: (context) => {
    const isStableBinding = createBindingStabilityInspector(context);
    const isStableCapability = createCapabilityStabilityInspector(
      context,
      receiverCallIsKnownSafe,
    );
    const state = {
      bindings: new WeakMap(),
      context,
      isStableBinding,
      isStableCapability,
    } satisfies BindingState;
    const globalUrlCandidates: {
      readonly node: ESTree.NewExpression;
      readonly origin: GlobalUrlOrigin;
    }[] = [];
    const globalUrlMutations: ExecutionOrder[] = [];
    const stability = {
      context,
      isStableBinding,
      isStableProjection: createProjectionStabilityInspector(
        context,
        createCallArgumentSafety(() => state),
      ),
    };
    const isImportMetaUrl = createImportMetaMatcher(stability, "url");
    const resolveStaticPath = createStaticPathResolver(stability);
    const locate = createTraversalLocator(context.physicalFilename);
    const reportAncestorCall = createAncestorCallReporter({
      context,
      isImportMetaDirname: createImportMetaMatcher(stability, "dirname"),
      locate,
      resolveStaticPath,
    });

    return {
      AssignmentExpression: (node): void => {
        if (isGlobalUrlAssignmentTarget(context, node.left))
          globalUrlMutations.push(getExecutionOrder(node));
      },
      CallExpression: (node): void => {
        if (isGlobalUrlMutationCall(context, node))
          globalUrlMutations.push(getExecutionOrder(node));

        const callee = unwrapTransparentExpression(node.callee);
        const memberMethodName =
          callee.type === "MemberExpression" &&
          callee.property.type !== "PrivateIdentifier"
            ? getPathMethodName(
                getStaticPropertyKey(callee.property, callee.computed) ?? "",
              )
            : undefined;
        const namespaceFlavor =
          callee.type === "MemberExpression"
            ? getPathNamespaceFlavor(state, callee.object)
            : undefined;

        if (
          callee.type === "MemberExpression" &&
          memberMethodName !== undefined &&
          namespaceFlavor !== undefined
        ) {
          reportAncestorCall(node, {
            flavor: namespaceFlavor,
            methodName: memberMethodName,
          });
          return;
        }

        if (callee.type !== "Identifier") return;

        const capability = getBindingCapability(state, callee);
        if (capability?.kind === "path-method")
          reportAncestorCall(node, capability);
      },
      NewExpression: (node): void => {
        const constructor = getUrlConstructor(state, node.callee);
        if (constructor === undefined) return;

        const [relativePath, baseUrl] = node.arguments;
        const staticRelativePath =
          relativePath === undefined || relativePath.type === "SpreadElement"
            ? undefined
            : resolveStaticPath(relativePath);
        if (
          staticRelativePath !== undefined &&
          baseUrl !== undefined &&
          baseUrl.type !== "SpreadElement" &&
          isImportMetaUrl(baseUrl) &&
          isHardcodedRootTraversal([staticRelativePath], {
            location: locate(true),
            operation: "url",
            startsAtFirstArgument: false,
          })
        )
          if (constructor.origin.kind === "global")
            globalUrlCandidates.push({ node, origin: constructor.origin });
          else context.report({ messageId: forbiddenMessageId, node });
      },
      "Program:exit": (): void => {
        for (const { node, origin } of globalUrlCandidates)
          if (globalUrlOriginIsTrusted(origin, globalUrlMutations))
            context.report({ messageId: forbiddenMessageId, node });
      },
      UnaryExpression: (node): void => {
        if (
          node.operator === "delete" &&
          isGlobalUrlAssignmentTarget(context, node.argument)
        )
          globalUrlMutations.push(getExecutionOrder(node));
      },
      UpdateExpression: (node): void => {
        if (isGlobalUrlAssignmentTarget(context, node.argument))
          globalUrlMutations.push(getExecutionOrder(node));
      },
    };
  },
  meta: {
    docs: { description: messages[forbiddenMessageId] },
    messages,
    schema: [],
    type: "problem",
  },
};
