// Boundary exercise action-smoke fixture setup and verification with real Git.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import * as BunServices from "@effect/platform-bun/BunServices";
import { Effect, Exit, Schema } from "effect";

import { setupActionSmoke, verifyActionSmoke } from "../src/action-smoke";

const SmokeConfig = Schema.Struct({
  fork: Schema.Struct({ branch: Schema.String }),
  patches: Schema.Array(Schema.Struct({ id: Schema.String })),
});

await test("setupActionSmoke builds fixture repos and verifyActionSmoke checks outcomes", async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "carry-smoke-test-"));
  try {
    const fixture = await Effect.runPromise(
      setupActionSmoke(temp).pipe(Effect.provide(BunServices.layer)),
    );
    const configRaw = await fs.readFile(
      path.join(fixture.fork, ".carry/config.json"),
      "utf8",
    );
    const config = Schema.decodeUnknownSync(SmokeConfig)(JSON.parse(configRaw));
    assert.equal(config.fork.branch, "carry/published");
    assert.equal(config.patches[0]?.id, "greeting");

    const badPromotion = await Effect.runPromiseExit(
      verifyActionSmoke({
        candidate: "0".repeat(40),
        directory: temp,
        guarantee: "checked",
        promotion: "AlreadyPromoted",
      }).pipe(Effect.provide(BunServices.layer)),
    );
    assert.ok(Exit.isFailure(badPromotion));
  } finally {
    await fs.rm(temp, { force: true, recursive: true });
  }
});
