import assert from "node:assert/strict";
import { test } from "node:test";

import {
  transitionChanges,
  backupRef,
  directBackup,
  expiredBackups,
} from "#src/promote/refs";
import { Sha } from "@carry/domain/identifiers";

await test("only the recorded direct transition authorizes a replacement on retry", () => {
  const candidate = Sha.make("a".repeat(40));
  const previous = Sha.make("b".repeat(40));
  const unrelated = Sha.make("c".repeat(40));
  const retry = { candidate, previous };
  assert.equal(directBackup(retry, candidate), false);
  assert.equal(directBackup(retry, candidate, unrelated), false);
  assert.equal(directBackup(retry, candidate, previous), previous);
  assert.equal(directBackup({ candidate }, candidate, previous), previous);
  assert.equal(
    directBackup({ candidate, previous: candidate }, candidate, previous),
    previous,
  );
  assert.equal(directBackup(retry, previous, unrelated), previous);
});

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

await test("preparing C preserves the current B to A rollback evidence", () => {
  const prefix = "refs/carry/transitions/main/";
  const prior = Sha.make("a".repeat(40));
  const current = Sha.make("b".repeat(40));
  const next = Sha.make("c".repeat(40));
  const refs = new Map([
    [`${prefix}${current}`, prior],
    [`${prefix}${prior}`, prior],
  ]);
  const marker = `${prefix}${next}`;
  assert.deepEqual(transitionChanges({ marker, prefix }, current, refs), [
    { ref: marker, to: current },
    { expected: prior, ref: `${prefix}${prior}` },
  ]);
});
