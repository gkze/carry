import assert from "node:assert/strict";
import { test } from "node:test";

import { permitsJsonRepair, permitsJsonRepairs } from "#src/json-repair";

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

await test("multiple hex rules compose on the same file", () => {
  const file = {
    keys: ["plugins", "file", "hash"],
    kind: "hex",
    path: "records.json",
  } as const;
  const review = {
    keys: ["plugins", "review", "hash"],
    kind: "hex",
    path: "records.json",
  } as const;
  const base =
    '{"plugins":{"file":{"hash":"aaaa"},"review":{"hash":"1111"}},"other":1}';
  assert.ok(
    permitsJsonRepairs(
      [file, review],
      base,
      base.replace("aaaa", "bbbb").replace("1111", "2222"),
    ),
  );
  assert.ok(
    permitsJsonRepairs([file, review], base, base.replace("aaaa", "bbbb")),
  );
  assert.equal(permitsJsonRepairs([file, review], base, base), false);
  assert.equal(
    permitsJsonRepairs(
      [file, review],
      base,
      base.replace("aaaa", "bbbb").replace("1111", "ZZZZ"),
    ),
    false,
  );
  assert.equal(
    permitsJsonRepairs(
      [file, review],
      base,
      base
        .replace("aaaa", "bbbb")
        .replace("1111", "2222")
        .replace('"other":1', '"other":2'),
    ),
    false,
  );
});

await test("multiple insert rules compose on the same file", () => {
  const first = { path: "a", tier: 6 };
  const second = { path: "b", tier: 6 };
  const rules = [
    { entry: first, key: "path", kind: "insert", path: "docs.json" },
    { entry: second, key: "path", kind: "insert", path: "docs.json" },
  ] as const;
  const other = { path: "c" };
  const base = render([other]);
  assert.ok(permitsJsonRepairs(rules, base, render([other, first, second])));
  assert.ok(permitsJsonRepairs(rules, base, render([second, other, first])));
  assert.ok(permitsJsonRepairs(rules, base, render([other, first])));
  assert.equal(permitsJsonRepairs(rules, base, base), false);
  assert.equal(
    permitsJsonRepairs(rules, base, render([other, first, first])),
    false,
  );
  assert.equal(
    permitsJsonRepairs(
      rules,
      base,
      render([other, first, second, { path: "d" }]),
    ),
    false,
  );
});
