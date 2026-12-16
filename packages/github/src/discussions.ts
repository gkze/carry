import { Effect, Layer, Option, Schema } from "effect";

import { Discussions } from "@carry/engine/discussions";

import { linkedIssues } from "./linked-issues";
import { parseRemote } from "./remote";

const issue = Schema.decodeUnknownEffect(
  Schema.Struct({ body: Schema.NullOr(Schema.String), title: Schema.String }),
);
const excerpt = 1000;
const github = new URL("https://github.com");

/** The issues API also includes pull requests. Never send fork credentials. */
export const githubDiscussions = (
  send: (url: string, options: RequestInit) => Promise<Response> = fetch,
) =>
  Layer.succeed(
    Discussions,
    Discussions.of({
      read: (url, subjects) =>
        Effect.gen(function* () {
          const target = parseRemote(url, github);
          const ids = linkedIssues(subjects);
          if (target === undefined || ids.length === 0)
            return {
              coverage: "unavailable",
              note: "no linked GitHub discussions",
            } as const;
          const base = `https://api.github.com/repos/${target.owner}/${target.name}`;
          const replies = yield* Effect.forEach(
            ids,
            (id) =>
              Effect.tryPromise(async (signal) => {
                const result = await send(`${base}/issues/${id}`, {
                  redirect: "error",
                  signal,
                });
                if (!result.ok)
                  throw new Error("GitHub discussion unavailable");
                return result.json();
              }).pipe(
                Effect.flatMap(issue),
                Effect.timeout("5 seconds"),
                Effect.map(({ body, title }) =>
                  `#${id} ${title} ${body ?? ""}`.slice(0, excerpt),
                ),
                Effect.option,
              ),
            { concurrency: ids.length },
          );
          const notes = replies.flatMap((reply) => Option.toArray(reply));
          return notes.length === 0
            ? ({
                coverage: "unavailable",
                note: "GitHub discussions unavailable",
              } as const)
            : ({ coverage: "partial", note: notes.join("\n") } as const);
        }),
    }),
  );
