import { definePlugin } from "@oxlint/plugins";

import { compactArrowReturnsRule } from "./rules/compact-arrow-returns";
import { compactControlStatementsRule } from "./rules/compact-control-statements";
import { constArrowFunctionsRule } from "./rules/const-arrow-functions";
import { explicitExportedConstTypesRule } from "./rules/explicit-exported-const-types";
import { noDefiniteAssignmentAssertionsRule } from "./rules/no-definite-assignment-assertions";
import { noHardcodedRootTraversalRule } from "./rules/no-hardcoded-root-traversal";
import { noImportExtensionsRule } from "./rules/no-import-extensions";
import { splitLongStringsRule } from "./rules/split-long-strings";

export const plugin = definePlugin({
  meta: { name: "@carry/oxlint-plugin" },
  rules: {
    "compact-arrow-returns": compactArrowReturnsRule,
    "compact-control-statements": compactControlStatementsRule,
    "const-arrow-functions": constArrowFunctionsRule,
    "explicit-exported-const-types": explicitExportedConstTypesRule,
    "no-definite-assignment-assertions": noDefiniteAssignmentAssertionsRule,
    "no-hardcoded-root-traversal": noHardcodedRootTraversalRule,
    "no-import-extensions": noImportExtensionsRule,
    "split-long-strings": splitLongStringsRule,
  },
});

/* Oxlint's JavaScript plugin loader consumes the default export. */
// oxlint-disable-next-line import/no-default-export
export default plugin;
