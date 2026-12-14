// Boundary execute the carry-dev CLI subprocess to verify command tree wiring.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

/* Node supplies a custom promisify overload; its callback returns a handle. */
// oxlint-disable-next-line typescript/strict-void-return
const exec = promisify(execFile);
const entry = path.join(import.meta.dirname, "../src/main.ts");
const help = await exec("bun", [entry, "--help"]);

await test("carry-dev prints top-level help with all workflow subcommands", () => {
  for (const name of [
    "check",
    "typecheck",
    "lint",
    "format",
    "hooks",
    "test",
    "npm",
    "release",
    "action-smoke",
  ])
    assert.match(help.stdout, new RegExp(`\\b${name}\\b`, "u"));
});
