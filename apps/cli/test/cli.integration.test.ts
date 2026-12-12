// Boundary the CLI builds help from the real command tree.
/*
 * CLI flag contract: every flag across the `carry` command tree has a long
 * kebab-case name, at least one unique single-character short alias, and no
 * collision with built-in flags (`-h`, `-v`).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";

import { carry } from "../src/command";

const longName = /^[a-z][a-z0-9-]+$/u;
const shortAlias = /^-[A-Za-z]$/u;
const reservedShort = new Set(["-h", "-v"]);

const HelpDoc = Schema.Struct({
  flags: Schema.Array(
    Schema.Struct({
      aliases: Schema.Array(Schema.String),
      name: Schema.String,
    }),
  ),
});

interface CommandNode {
  readonly name: string;
  readonly subcommands: readonly {
    readonly commands: readonly CommandNode[];
  }[];
}

const helpOf = (command: CommandNode, path: readonly string[]) => {
  const build: unknown = Reflect.get(command, "buildHelpDoc");
  if (typeof build !== "function")
    throw new Error(`${path.join(" ")}: missing buildHelpDoc`);
  return Schema.decodeUnknownSync(HelpDoc)(
    Reflect.apply(build, command, [path]),
  );
};

interface NamedCommand {
  readonly command: CommandNode;
  readonly path: readonly string[];
}

const walk = (
  command: CommandNode,
  path: readonly string[],
): readonly NamedCommand[] => {
  const here: NamedCommand = { command, path };
  const children = command.subcommands.flatMap((group) =>
    group.commands.flatMap((child) => walk(child, [...path, child.name])),
  );
  return [here, ...children];
};

await test("every CLI flag defines both a long name and a unique short alias", () => {
  const commands = walk(carry, [carry.name]);
  assert.ok(commands.length >= 8);
  for (const { command, path } of commands) {
    const label = path.join(" ");
    const seen = new Set<string>();
    const help = helpOf(command, path);
    for (const flag of help.flags) {
      assert.match(
        flag.name,
        longName,
        `${label}: flag --${flag.name} must use a kebab-case long name`,
      );
      assert.ok(
        !seen.has(flag.name),
        `${label}: duplicate flag name --${flag.name}`,
      );
      seen.add(flag.name);
      const shorts = flag.aliases.filter((alias) => shortAlias.test(alias));
      assert.ok(
        shorts.length > 0,
        `${label}: flag --${flag.name} is missing a 1-character short alias`,
      );
      for (const alias of shorts) {
        assert.ok(
          !reservedShort.has(alias),
          `${label}: ${alias} on --${flag.name} is reserved`,
        );
        assert.ok(
          !seen.has(alias),
          `${label}: duplicate short alias ${alias} on --${flag.name}`,
        );
        seen.add(alias);
      }
    }
  }
});
