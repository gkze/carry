import assert from "node:assert/strict";
import { test } from "node:test";

import formatterConfig from "../../../oxfmt.config";
import { getLineWidth } from "../src/rules/line-width";

await test(`the rule default stays aligned with the repository \
formatter`, () => {
  assert.equal(getLineWidth([]), formatterConfig.printWidth);
});

await test(`width defaults to 80 and validates the generated options \
contract`, () => {
  assert.equal(getLineWidth([]), 80);
  assert.equal(getLineWidth([{}]), 80);
  assert.equal(getLineWidth([{ lineWidth: 100 }]), 100);
  assert.equal(getLineWidth([{ lineWidth: 1 }]), 1);
  for (const lineWidth of [0, -1, 1.5, "80", null])
    assert.throws(() => getLineWidth([{ lineWidth }]));
  assert.throws(() => getLineWidth([{ unexpected: true }]));
});
