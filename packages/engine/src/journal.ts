import { pathToFileURL } from "node:url";

import * as LibsqlClient from "@effect/sql-libsql/LibsqlClient";
import type { Redacted } from "effect";
import { Context, Effect, Layer } from "effect";

import { StateConflict } from "./errors";

export interface RemoteJournal {
  readonly authToken: Redacted.Redacted;
  readonly url: string;
}

/** Claim a dedicated database before SingleRunner sees any stored messages. */
export const journalLayer = (
  filename: string,
  remote?: RemoteJournal & { readonly owner: string },
) => {
  if (remote === undefined)
    return LibsqlClient.layer({ url: pathToFileURL(filename).href });
  const { authToken, owner, url } = remote;
  return LibsqlClient.layer({ authToken, url }).pipe(
    Layer.tap((services) =>
      Effect.gen(function* () {
        const sql = Context.get(services, LibsqlClient.LibsqlClient);
        yield* sql`CREATE TABLE IF NOT EXISTS carry_owner (
          slot INTEGER PRIMARY KEY CHECK(slot = 1), identity TEXT NOT NULL
        )`;
        yield* sql`INSERT OR IGNORE INTO carry_owner VALUES (1, ${owner})`;
        const rows =
          yield* sql`SELECT slot FROM carry_owner WHERE identity = ${owner}`;
        if (rows.length !== 1)
          return yield* new StateConflict({
            reason: "the remote journal belongs to another run",
          });
      }).pipe(
        Effect.mapError((error) =>
          error._tag === "StateConflict"
            ? error
            : new StateConflict({
                reason: "cannot open the remote Turso journal",
              }),
        ),
      ),
    ),
  );
};
