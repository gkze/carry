import assert from "node:assert/strict";
import { test } from "node:test";

import { turnLimit, budgetStop, conversation } from "#src/repair/budget";

await test("limit the next turn using all recorded usage and fail closed on missing usage", () => {
  const usage = { input: 3, output: 2 };
  const turns = [{ usage }, { usage }];
  assert.equal(budgetStop({}, [{}]), undefined);
  assert.equal(budgetStop({ maxTokens: 11 }, turns), undefined);
  assert.match(budgetStop({ maxTokens: 10 }, turns) ?? "", /token/u);
  assert.match(budgetStop({ maxTokens: 10 }, [{}]) ?? "", /usage/u);
  assert.match(
    budgetStop(
      {
        cost: {
          inputUsdPerMillion: 2,
          maxUsd: 0.00002,
          outputUsdPerMillion: 2,
        },
      },
      turns,
    ) ?? "",
    /cost/u,
  );
});

await test("compact at complete turn boundaries and resume with the fresh transcript", () => {
  const first = {
    messages: ["large tool call", "result"],
    note: "updated foo",
  };
  const compact = conversation([first], 10);
  assert.deepEqual(compact.history, []);
  assert.match(compact.summary ?? "", /updated foo/u);
  assert.deepEqual(
    conversation([first, { messages: ["ok"], note: "" }], 10).history,
    ["ok"],
  );
  assert.deepEqual(conversation([first]).history, first.messages);
});

await test("only new conflict lows earn bounded extra turns", () => {
  const policy = { maxTurns: 3, progressTurns: 4 };
  assert.equal(turnLimit(policy, 4, [4, 4, 4]), 3);
  assert.equal(turnLimit(policy, 4, [3, 4, 3]), 4);
  assert.equal(turnLimit(policy, 4, [2, 1, 0]), 7);
  assert.equal(turnLimit(policy, 10, [0]), 7);
  assert.equal(turnLimit({ maxTurns: 3 }, 4, [0]), 3);
});
