import assert from "node:assert/strict";
import { test } from "node:test";

import { permitsJsonRepair } from "#src/json-repair";

const hash = {
  keys: ["plugin", "hash"],
  kind: "hex",
  path: "records.json",
} as const;
const record = '{"plugin":{"hash":"a01f"},"other":1}';

const render = (items: readonly unknown[]) =>
  `${JSON.stringify(items, undefined, 2)}\n`;
await test("only the named, same-width hex value may change", () => {
  assert.ok(permitsJsonRepair(hash, record, record.replace("a01f", "b012")));
  for (const value of ["abc", "oops", "ffff", "FFFF"]) {
    assert.equal(
      permitsJsonRepair(
        hash,
        record,
        record.replace("a01f", value).replace('"other":1', '"other":2'),
      ),
      false,
    );
  }
  for (const value of ["abc", "oops", "FFFF"])
    assert.equal(
      permitsJsonRepair(hash, record, record.replace("a01f", value)),
      false,
    );
  for (const bad of [
    "{}",
    "invalid",
    '{"plugin":null}',
    '{"plugin":{"hash":"1234","hash":"abcd"},"other":1}',
  ])
    assert.equal(permitsJsonRepair(hash, bad, record), false);
});

await test("an array may gain only the configured record with a new identity", () => {
  const entry = { path: "a", tier: 6 };
  const rule = {
    entry,
    key: "path",
    kind: "insert",
    path: "docs.json",
  } as const;
  const other = { path: "b" };
  const base = render([other]);
  assert.ok(permitsJsonRepair(rule, base, render([other, entry])));
  assert.ok(permitsJsonRepair(rule, base, render([entry, other])));
  for (const items of [
    [entry],
    [other, { ...entry, tier: 5 }],
    [entry, other, entry],
  ])
    assert.equal(permitsJsonRepair(rule, base, render(items)), false);
  assert.equal(
    permitsJsonRepair(
      rule,
      render([{ path: "a" }]),
      render([{ path: "a" }, entry]),
    ),
    false,
  );
});
