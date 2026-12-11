/*
 * Flags and environment settings that several `carry` commands share.
 */
import path from "node:path";

import { Config, Option } from "effect";
import type { Layer } from "effect";
import { Argument, Flag } from "effect/cli";

import { PatchId } from "@carry/domain/identifiers";
import { anonymous, fromToken } from "@carry/engine/credentials";
import type { Credentials } from "@carry/engine/credentials";
import { defaultConfigPath } from "@carry/engine/files";

export const repository = Flag.String("repository").pipe(
  Flag.withAlias("C"),
  Flag.withDescription("The fork checkout Carry operates in."),
  Flag.withDefault("."),
);

export const config = Flag.String("config").pipe(
  Flag.withAlias("c"),
  Flag.withDescription(
    `The configuration file, relative to the repository: ${defaultConfigPath}.`,
  ),
  Flag.withDefault(defaultConfigPath),
);

export const configFile = (options: { config: string; repository: string }) =>
  path.resolve(options.repository, options.config);

/** A forge token from `CARRY_TOKEN`, kept out of argument lists and logs. */
export const token = Config.option(Config.Redacted("CARRY_TOKEN"));

/** Credentials for fetches and pushes from `CARRY_TOKEN`, if it is set. */
export const credentials = token.pipe(
  Config.map((secret): Layer.Layer<Credentials> =>
    Option.match(secret, { onNone: () => anonymous, onSome: fromToken }),
  ),
);

export const state = Flag.String("state").pipe(
  Flag.withAlias("s"),
  Flag.withDescription("Journal and worktree directory."),
  Flag.optional,
);

export const stateOption = (value: Option.Option<string>) =>
  Option.match(value, {
    onNone: () => ({}),
    onSome: (directory) => ({ state: directory }),
  });

export const patchId = Argument.String("patch").pipe(
  Argument.withSchema(PatchId),
  Argument.withDescription("The configured patch's id."),
);

export const forge = Config.all({
  endpoint: Config.String("GITHUB_GRAPHQL_URL").pipe(
    Config.withDefault("https://api.github.com/graphql"),
  ),
  serverUrl: Config.String("GITHUB_SERVER_URL").pipe(
    Config.withDefault("https://github.com"),
  ),
});
