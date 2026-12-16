// Boundary the adapter resolves a local Git remote.
import assert from "node:assert/strict";

import * as BunServices from "@effect/platform-bun/BunServices";
import { Effect, Redacted, Result, Schema } from "effect";

import { RunId } from "@carry/domain/identifiers";
import { RefTransaction } from "@carry/engine/transaction";
import { selectTransaction } from "@carry/github/select";
import { repositoryTest } from "@carry/testing/fixture";
import type { Repositories } from "@carry/testing/fixture";

/** Select a transaction for the fixture fork and resolve it. */
const select = (
  repositories: Repositories,
  requireAtomic: boolean,
  remote = repositories.fork,
) =>
  Effect.runPromise(
    selectTransaction({
      endpoint: "https://api.github.com/graphql",
      remote,
      repository: repositories.checkout,
      requireAtomic,
      run: Schema.decodeUnknownSync(RunId)("r1"),
      serverUrl: "https://github.com",
      token: Redacted.make("secret"),
    }).pipe(
      Effect.flatMap((layer) =>
        Effect.gen(function* () {
          return yield* RefTransaction;
        }).pipe(Effect.provide(layer)),
      ),
      Effect.result,
      Effect.provide(BunServices.layer),
    ),
  );

await repositoryTest(
  "selection fails closed when atomicity is required",
  async (repositories) => {
    const refused = await select(repositories, true);
    assert.ok(Result.isFailure(refused));
    assert.equal(refused.failure._tag, "PromotionRejected");
    const fallback = await select(repositories, false);
    assert.ok(Result.isSuccess(fallback));
    assert.equal(fallback.success.guarantee, "checked");
  },
);

await repositoryTest(
  "an atomic rejection omits URL credentials",
  async (repositories) => {
    const refused = await select(
      repositories,
      true,
      "https://user:private@example.org/owner/fork.git",
    );
    assert.ok(Result.isFailure(refused));
    assert.equal(refused.failure._tag, "PromotionRejected");
    assert.doesNotMatch(refused.failure.message, /private/u);
  },
);
