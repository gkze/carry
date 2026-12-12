# Agent instructions

## Commands

- `bun install`, then `bun run check` before declaring work complete. It runs
  the type check, the root lint policy, the format check, and every test.
- `bun run format` applies Oxfmt; do not hand-format.
- Run lint only through `bun run lint`. It uses `--disable-nested-config` and
  runs Oxlint under Bun so the TypeScript plugin loads.
- Keep Git hooks read-only and offline. Use installed tools, check mode and
  `typecheck:hook`. Keep fixes, staging, stashing, dependency installation and
  tests above the unit tier out of both hooks. Verify hook changes with
  `hk validate --deny-warnings` and the disposable hook fixtures.

## Test ladder

- Start with a failing `*.unit.test.ts` under the owning package's `test/`.
  Extract the decision from its adapter. Pass explicit values, use in-memory
  fakes or Effect layers and advance a TestClock for time-based behavior. Run
  `bun run test:unit` while iterating.
- Unit code and its runtime imports must be deterministic. Keep Git, SQLite,
  filesystem, subprocesses, provider SDKs, live time, randomness, networking and
  ambient environment out. Use type-only imports for boundary types.
- Move up only for a behavior the lower tier cannot prove. Use
  `*.integration.test.ts` for one adapter or tool and `*.e2e.test.ts` for
  complete workflows, host execution and durable recovery. Begin either file
  with `// Boundary ` and explain the real behavior under test. Keep policy
  cases in the unit suite even when the workflow also exercises them.
- Each test must pass alone. Use `repositoryTest` for disposable repositories.
  Own and clean up all state, including on failure. Never depend on a sibling
  test, mutate shared environment or contact live providers.
- Root lint checks classification and follows unit imports. If it flags a
  dependency, separate the adapter. Do not relabel a test just to pass lint.
  Cover changes to the ladder in `packages/testing/test`.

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
