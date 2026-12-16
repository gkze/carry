import assert from "node:assert/strict";
import { test } from "node:test";

import { backupRef, expiredBackups } from "#src/promote/refs";
import { Sha } from "@carry/domain/identifiers";

await test("retention reserves space for the replaced tip across a rewind", () => {
  const first = Sha.make("a".repeat(40));
  const second = Sha.make("b".repeat(40));
  const added = Sha.make("c".repeat(40));
  const replacing = backupRef(added, 1);
  const backups = new Map([
    [backupRef(first, 2), first],
    [backupRef(second, 3), second],
  ]);
  const expired = [{ expected: first, ref: backupRef(first, 2) }];
  assert.deepEqual(expiredBackups(backups, replacing, 2), expired);
  backups.set(replacing, added);
  assert.deepEqual(expiredBackups(backups, replacing, 2), expired);
  assert.deepEqual(expiredBackups(backups, undefined, 2), [
    { expected: added, ref: replacing },
  ]);
});
