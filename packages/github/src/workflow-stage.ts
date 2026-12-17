import { Effect, Schema } from "effect";

import { VerificationIdentity } from "#operations";
import type { WorkflowRequest } from "@carry/engine/workflows";
import { open, remoteDestinations } from "@carry/git/repository";

import { GitHubServer, parseRemote } from "./remote";
import type { GitHubOptions } from "./transaction";
import { github, graphql } from "./transaction";
import { isolated } from "./verification";

const endpoint = "https://api.github.com/graphql";

/** Authenticate the staging authority before any ref write or dispatch. */
export const sandbox = (
  input: WorkflowRequest,
  repo: string,
  auth: Pick<GitHubOptions, "send" | "token">,
) =>
  Effect.gen(function* () {
    const serverUrl =
      yield* Schema.decodeEffect(GitHubServer)("https://github.com");
    const target = parseRemote(`https://github.com/${repo}`, serverUrl);
    if (target === undefined || `${target.owner}/${target.name}` !== repo)
      return yield* Effect.fail(
        "Expected CARRY_WORKFLOW_REPOSITORY=owner/repo",
      );
    const [destinations, reply] = yield* Effect.all(
      [
        open(input.repository).pipe(
          Effect.flatMap((repository) =>
            remoteDestinations(repository, input.forkRemote),
          ),
        ),
        graphql({ endpoint, ...auth }, VerificationIdentity, target),
      ],
      { concurrency: 2 },
    );
    const { repository, viewer } = yield* Schema.decodeUnknownEffect(
      VerificationIdentity.result,
    )(reply.data);
    if (
      (reply.errors?.length ?? 0) > 0 ||
      repository === null ||
      !isolated(
        { ...destinations, target: repo, upstream: input.upstreamUrl },
        { ...repository, login: viewer.login },
      )
    )
      return yield* Effect.fail(
        "Use the built-in Actions token of a private, independent sandbox",
      );
    return (branch: string) => {
      const ref = `refs/heads/${branch}`;
      const refs = github({
        endpoint,
        repository: input.repository,
        serverUrl,
        staging: `refs/carry/stage/${branch}`,
        target,
        ...auth,
      });
      const read = refs
        .read([ref])
        .pipe(Effect.map((values) => values.get(ref)));
      const remove = Effect.gen(function* () {
        const found = yield* read;
        if (found === undefined) return;
        yield* refs.apply([{ expected: input.commit, ref }]);
      });
      return { create: refs.apply([{ ref, to: input.commit }]), read, remove };
    };
  });
