import { definePlugin } from "@oxlint/plugins";

import { compactArrowReturnsRule } from "#src/rules/compact-arrow-returns";
import { compactControlStatementsRule } from "#src/rules/compact-control-statements";
import { constArrowFunctionsRule } from "#src/rules/const-arrow-functions";
import { explicitExportedConstTypesRule } from "#src/rules/explicit-exported-const-types";
import { noDefiniteAssignmentAssertionsRule } from "#src/rules/no-definite-assignment-assertions";
import { noHardcodedRootTraversalRule } from "#src/rules/no-hardcoded-root-traversal";
import { noImportExtensionsRule } from "#src/rules/no-import-extensions";
import { splitLongStringsRule } from "#src/rules/split-long-strings";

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
