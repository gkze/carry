/*
 * Entry points shared by every host: a terminal, a GitHub Actions step, or a
 * future service. Hosts supply the platform layer and choose a repair engine;
 * everything else is composed here once.
 */
import path from "node:path";

import { Effect, FileSystem } from "effect";
import type { Layer } from "effect";

import { configDigest } from "@carry/domain/config";

import { anonymous } from "./credentials";
import type { Credentials } from "./credentials";
import { asGitFailure } from "./errors";
import { stateDirectory } from "./files";
import { promote } from "./promote";
import type { PromoteInput } from "./promote";
import { runRefresh } from "./refresh-run";
import type { RefreshOptions } from "./refresh-run";
import { claimRun, pruneRuns, withStateLock } from "./state";
import type { RefTransaction } from "./transaction";

export type { RefreshOptions } from "./refresh-run";

/**
 * Refresh the stack as the durable run `options.run` and write its manifest.
 * Running the same identity again resumes or replays that run; reusing it under
 * another configuration is refused. Runs beyond the configured retention are
 * pruned afterwards, whether the refresh succeeded or not.
 */
export const refresh = <E = never>(options: RefreshOptions<E>) =>
  Effect.gen(function* () {
    const repository = path.resolve(options.repository);
    const state = yield* asGitFailure(
      stateDirectory(repository, options.state),
    );
    yield* FileSystem.FileSystem.use((fs) =>
      fs.makeDirectory(state, { recursive: true }),
    );
    return yield* withStateLock(
      state,
      claimRun(state, options.run, configDigest(options.config)).pipe(
        Effect.andThen(runRefresh(options, repository, state)),
        Effect.ensuring(
          asGitFailure(
            pruneRuns(repository, state, options.config.retention.runs),
          ).pipe(
            Effect.tapError((error) =>
              Effect.logWarning(`post-refresh prune failed: ${error.message}`),
            ),
            Effect.ignore,
          ),
        ),
      ),
    );
  });

/**
 * Publish a refreshed stack through `transaction`, the host's choice of how
 * remote refs move; see {@link promote}.
 */
export const publish = (
  options: PromoteInput,
  transaction: Layer.Layer<RefTransaction>,
  credentials: Layer.Layer<Credentials> = anonymous,
) =>
  Effect.gen(function* () {
    const repository = path.resolve(options.repository);
    const state = yield* asGitFailure(
      stateDirectory(repository, options.state),
    );
    return yield* withStateLock(
      state,
      promote({ ...options, repository, state }).pipe(
        Effect.provide([transaction, credentials]),
      ),
    );
  });

/** Remove all but the newest `keep` runs from a state directory. */
export const prune = (options: {
  readonly keep: number;
  readonly repository: string;
  readonly state?: string;
}) =>
  Effect.gen(function* () {
    const repository = path.resolve(options.repository);
    const state = yield* asGitFailure(
      stateDirectory(repository, options.state),
    );
    return yield* withStateLock(
      state,
      asGitFailure(pruneRuns(repository, state, options.keep)),
    );
  });
