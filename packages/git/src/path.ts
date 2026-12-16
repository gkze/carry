export type Access = "read" | "write" | "remove" | "inspect";

export const isGitName = (component: string) =>
  component.toLowerCase() === ".git";

/** Only directory reads may address the worktree itself. */
export const acceptsPath = (components: readonly string[], access: Access) =>
  !components.some((part) => part === ".." || isGitName(part)) &&
  (access === "read" || components.some((part) => part !== "" && part !== "."));
