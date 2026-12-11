/*
 * Forbids TypeScript definite-assignment assertions so initialization remains
 * statically provable.
 * Example: `class Cache { client!: Client; }` is rejected.
 */

import type { CreateRule } from "@oxlint/plugins";

const forbiddenMessageId = "forbidden";
const messages = {
  [forbiddenMessageId]: "Definite-assignment assertions are forbidden.",
} as const satisfies Readonly<Record<typeof forbiddenMessageId, string>>;

export const noDefiniteAssignmentAssertionsRule: CreateRule = {
  create: (context) => ({
    AccessorProperty: (node): void => {
      if (node.definite === true)
        context.report({ messageId: forbiddenMessageId, node: node.key });
    },
    PropertyDefinition: (node): void => {
      if (node.definite === true)
        context.report({ messageId: forbiddenMessageId, node: node.key });
    },
    VariableDeclarator: (node): void => {
      if (node.definite === true)
        context.report({ messageId: forbiddenMessageId, node: node.id });
    },
  }),
  meta: {
    docs: { description: messages[forbiddenMessageId] },
    messages,
    schema: [],
    type: "problem",
  },
};
