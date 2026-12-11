# Agent instructions

## Commands

- `bun install`, then `bun run check` before declaring work complete. It runs
  the type check, the root lint policy, the format check, and every test.
- `bun run format` applies Oxfmt; do not hand-format.
- Run lint only through `bun run lint`. It uses `--disable-nested-config` and
  runs Oxlint under Bun so the TypeScript plugin loads.

## Structure

- Domain meaning lives in `packages/domain` as Effect schemas. Hosts decode
  inputs once at their boundary; do not re-validate decoded values downstream.
- Repositories are reached only through `@carry/git/*`, which uses libgit2 via
  es-git. Do not spawn `git` outside test fixtures. Trailers go through
  `@carry/domain/trailers`.
- Workflow steps in `packages/engine` must stay resumable. Each activity starts
  from recorded object names, never from what a previous step left on disk.
- Hosts in `apps/` translate and render only. A maintenance decision belongs in
  the engine.
- Packages expose subpath modules through `exports`; there are no barrel files.

## Policy

- `oxlint.config.ts` is the single lint authority. Change a rule there, with its
  reason, rather than adding a suppression; a suppression needs a comment that
  explains why the rule does not apply.
- `packages/oxlint-plugin` is vendored from gkze/universe. Record any change to
  it in its README's provenance section.
- Do not commit generated or run state; `.git/carry/` holds journals and
  worktrees by default.
