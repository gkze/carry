# @carry/oxlint-plugin

Private, source-only Oxlint rules for Carry. The root export provides the named
`plugin` and the default export required by Oxlint's loader. The root
[lint configuration](../../oxlint.config.ts) loads the workspace as `carry`.

## Provenance

This package is vendored from [gkze/universe](https://github.com/gkze/universe)
`packages/oxlint-plugin` at commit `a6443901d0b63a4762649ead1ab42668f2719e04`.
Carry owns this copy; the copies do not sync, so port fixes deliberately. Five
local changes separate it from the source:

- Source and test modules use private `#src/*` subpath imports (mapped to
  `./src/*.ts` in `package.json`) so Node.js's native TypeScript loader can
  execute the plugin directly alongside Bun without file extensions; tests also
  use the workspace's `@carry/root` config paths.
- Test filenames identify the tier. CLI tests document their real boundary.
- The width options live in [`line-width.ts`](src/rules/line-width.ts) as one
  Effect decoder and its JSON Schema, instead of a generated codec from
  `@carry/schemas`. Oxlint validates the JSON Schema and the decoder reads the
  same closed shape; the option tests exercise both.
- Tests use the local [`support`](test/support.ts) helper instead of
  `@carry/repo-ops/testing`. The Universe-only import-policy test is not carried
  over.
- Diagnostic tests in [`compact-fixtures.ts`](test/compact-fixtures.ts) and
  [`split-long-strings.integration.test.ts`](test/split-long-strings.integration.test.ts)
  pass `--format agent` to `oxlint` so output parsing does not depend on ambient
  environment detection (such as `CLAUDECODE=1`).

## Split long strings

`carry/split-long-strings` ports the conservative transform from
[gkze/tsmono](https://github.com/gkze/tsmono/tree/main/packages/oxlint-plugin).
It reports and fixes over-width string literals only where syntax proves an
exact `string` initializer, return type, or direct assertion. Concatenation
preserves the decoded value, including whitespace, escapes, and Unicode.

Calls, properties, collections, JSX, module specifiers, directives, literal
types, `as const`, `satisfies`, and existing concatenations remain unchanged.
Unannotated literals and template literals also remain unchanged. The rule does
not expose or emulate a TypeScript checker. It declines a fix when the available
width cannot hold even one chunk; it is not a general line-length enforcer.

The optional `{ lineWidth: positiveInteger }` configuration defaults to 80,
matching [Oxfmt](../../oxfmt.config.ts). The option's JSON Schema and Effect
decoder live in [`line-width.ts`](src/rules/line-width.ts). Invalid options fail
validation. The rule is opt-in because its decisions depend on source layout.
Read-only lint does not rewrite files. To explicitly split selected strings:

```sh
bun run oxlint --disable-nested-config \
  --deny carry/split-long-strings --fix PATH
```

## Compact blocks

Two additional autofixable rules port the safe transforms from
[gkze/tsmono](https://github.com/gkze/tsmono/tree/main/packages/oxlint-plugin):

- `carry/compact-arrow-returns` replaces a single expression return in an arrow
  body with a concise body. It preserves object and sequence parentheses,
  TypeScript wrappers, comments, and statement termination.
- `carry/compact-control-statements` removes braces around safe single
  statements in conditionals and loops. Declarations, nested control flow,
  comments, and required blocks remain intact. Over-width statements use an
  indented continuation when possible.

Both share the generated width-options contract and default to 80 columns. These
layout-dependent transforms are opt-in. Root lint uses native
`arrow-body-style: as-needed`, whose decisions depend on syntax rather than line
width. Automatic control-block compaction and native `curly` are disabled. Oxfmt
preserves control blocks and owns line wrapping and import order.

## Additional policies

The plugin also exposes five rules ported from tsmono. The root lint
configuration enables `const-arrow-functions`,
`no-definite-assignment-assertions`, `no-hardcoded-root-traversal`, and
`no-import-extensions` as errors in ordinary `check`:

| Rule                                | Purpose                                                                             |
| ----------------------------------- | ----------------------------------------------------------------------------------- |
| `const-arrow-functions`             | Convert safe local, direct-call-only functions to const arrows                      |
| `explicit-exported-const-types`     | Require annotations on exported const values                                        |
| `no-definite-assignment-assertions` | Reject declaration-site initialization assertions                                   |
| `no-hardcoded-root-traversal`       | Detect static relative climbs that reach the repository root                        |
| `no-import-extensions`              | Detect JS/TS extensions and fix literal relative `.ts`, `.mts`, `.js`, `.mjs` paths |

The scope, binding-stability, and static-path helpers preserve the upstream
eligibility checks. The runtime-validation rule and its Zod-specific machinery
are not included. The four larger lexical-analysis modules retain local
`max-lines` exceptions to keep their related safety checks together.

Import extensions are enforced by `import/extensions` and the custom rule. The
fixer preserves query/hash suffixes and quote style; escaped literals, computed
paths, package imports, and other extensions remain diagnostic-only.

`explicit-exported-const-types` remains disabled because exported values retain
intentional Effect inference.

## Root traversal

`carry/no-hardcoded-root-traversal` rejects deriving the repository root by
counting `..` hops. It inspects static relative paths passed to
`new URL(path, import.meta.url)` and to Node `join` or `resolve` from recognized
`path`, `path/posix`, `path/win32`, and `url` bindings, including imports,
`require`, destructuring, and stable const aliases. Shared helpers own each
analysis:

- [`global-methods`](src/rules/global-methods.ts) resolves unshadowed globals,
  global-object members such as `globalThis.URL`, and exact const aliases. It
  also owns the one table of global methods that mutate their first argument.
- [`static-property`](src/rules/static-property.ts) evaluates static strings and
  numbers; [`projection`](src/rules/projection.ts) walks stable aliases and
  object projections to a static path, `import.meta.url`, or
  `import.meta.dirname`.
- [`global-url`](src/rules/global-url.ts) trusts the global `URL` only when no
  replacement can run before the read. Assignments, `delete`, and
  `Object.assign`, `defineProperty`, `defineProperties`, or `Reflect` writes of
  the global object count as replacements; prototype replacement cannot redefine
  the own `URL` property, so it does not.

The linted file's directory is the base for `import.meta.url` and for an
`import.meta.dirname` first argument. With that base, the rule locates the
repository by the nearest ancestor `.root` file, as `@carry/repo-ops` does, and
reports a climb whose highest directory is the repository root or outside it. A
climb that stays inside a component or reaches a sibling below the root is
allowed, such as `new URL("../", import.meta.url)` for a package directory. A
path whose final segment is `.root` is always reported.

When the base or repository is unknown, such as process-relative `resolve`, a
computed first argument, or a file outside a marked repository, only pure
ancestor paths such as `"../.."` and `.root` lookups are reported. Repository
code uses `findRoot` from `@carry/repo-ops`; tests use `repository` from
`@carry/repo-ops/testing`; pre-Effect bootstrap programs receive the root as an
argument.

## Fixing and formatting

Run each tool once with the accepted root configuration and explicit paths:

```sh
bun run oxlint --disable-nested-config --fix PATH
bun run oxfmt --disable-nested-config --write PATH
```

There is no convergence runner. Fixable lint rules own syntax; Oxfmt owns
layout. Unfixable diagnostics require a source correction, not another pass.
Completed edits remain if a tool fails. The regression test checks that one
lint-fix/format pass is unchanged by a second pass and leaves no lint findings.

## Development and verification

Add named rule exports under `src/rules/`, register them in `src/index.ts`, and
select severity in the root configuration. Prefer native Oxlint rules when they
provide the required semantics. Keep semantic eligibility separate from string
chunking and replacement construction.

```sh
bun test packages/oxlint-plugin/test
bun run lint
bun run typecheck
```

Tests load the public workspace entry through the real Oxlint CLI in temporary
files. They cover diagnostics, exact fixed bytes, runtime value preservation,
excluded contexts, invalid options without writes, repeated fixes, and Oxfmt
stability. A conformance check keeps the default width aligned with Oxfmt. No
separate native lint bridge or additional test runner is required. These tests
participate in `check`.

[Oxlint's JavaScript plugin API](https://oxc.rs/docs/guide/usage/linter/js-plugins)
is alpha. Keep the root catalog's `@oxlint/plugins` and `oxlint` versions
aligned and rerun these checks on upgrades.

Function declaration fixes decline nested call references whose execution timing
is unproven. Converted declarations receive an explicit semicolon so same-line
statements remain valid; const function initializers retain their existing
statement boundary.
