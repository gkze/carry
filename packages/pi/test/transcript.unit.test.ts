import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit } from "effect";

import { transcript } from "../src/transcript";

const counts = { cacheRead: 0, cacheWrite: 0, input: 1, output: 2 };
const call = {
  arguments: { path: "a.txt" },
  id: "1",
  name: "read",
  type: "toolCall",
};
const assistant = {
  api: "test",
  content: [
    {
      providerData: [42],
      thinking: "",
      thinkingSignature: "opaque",
      type: "thinking",
    },
    call,
  ],
  model: "test",
  provider: "test",
  providerData: { token: "opaque" },
  role: "assistant",
  stopReason: "toolUse",
  timestamp: 1,
  usage: { ...counts, cost: { ...counts, total: 3 }, totalTokens: 3 },
};
const result = {
  content: [{ text: "done", type: "text" }],
  isError: false,
  role: "toolResult",
  timestamp: 2,
  toolCallId: "1",
  toolName: "read",
};

await test("replay preserves provider fields on messages and content blocks", () => {
  const history = [
    { content: "instructions", role: "system", timestamp: 0 },
    { content: "request", role: "user", timestamp: 0 },
    assistant,
    result,
  ];
  assert.deepEqual(Effect.runSync(transcript(history)), history);
});

await test("malformed journal entries are defects even with a known role", () => {
  for (const message of [
    { role: "user" },
    { content: "request", role: "user", timestamp: "0" },
    { content: [{ type: "image" }], role: "user", timestamp: 0 },
    { content: [call], role: "system", timestamp: 0 },
    { ...assistant, content: "answer" },
    { ...assistant, content: [{ ...call, arguments: [] }] },
    { ...assistant, content: [{ thinking: 1, type: "thinking" }] },
    { ...assistant, stopReason: "unknown" },
    { ...assistant, usage: { ...assistant.usage, cost: {} } },
    { ...result, content: [{ type: "text" }] },
    { ...result, toolCallId: null },
    { ...result, isError: 0 },
    { ...result, role: "unknown" },
  ]) {
    const exit = Effect.runSyncExit(transcript([assistant, message]));
    assert.ok(Exit.isFailure(exit), JSON.stringify(message));
    assert.match(
      String(exit.cause),
      /the journaled Pi conversation is malformed/u,
    );
  }
});
