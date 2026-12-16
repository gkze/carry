# Carry

[![CI](https://github.com/gkze/carry/actions/workflows/check.yml/badge.svg)](https://github.com/gkze/carry/actions/workflows/check.yml)
[![Release](https://img.shields.io/github/v/release/gkze/carry?display_name=tag&sort=semver)](https://github.com/gkze/carry/releases)
[![npm](https://img.shields.io/npm/v/@gkze/carry)](https://www.npmjs.com/package/@gkze/carry)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Bun](https://img.shields.io/badge/runtime-Bun-f9f1e1.svg?logo=bun&logoColor=black)](https://bun.sh)
[![Effect](https://img.shields.io/badge/built%20with-Effect-111827.svg)](https://effect.website)

**Keep a fork's patch stack cleanly applied to its upstream.**

Carry replays each patch onto the latest upstream in dependency order, verifies
it, hands broken patches to a confined repair agent, and publishes the resulting
stack through a separate, zero-trust, leased atomic promotion.

See [docs/architecture.md](docs/architecture.md) for the full design, decisions,
and non-goals.

---

## Why Carry

- **Zero-trust two-job separation:** `refresh` runs untrusted repository checks
  and repair agents with a read-only token; `promote` runs no repository code,
  re-derives every commit from upstream + patch branches, and holds the only
  write token.
- **Atomic, leased GitHub promotion:** Stages objects under
  `refs/carry/staging/<run>/*` and moves every ref in one GraphQL `updateRefs`
  mutation with `beforeOid` leases (fails closed unless
  `require-atomic: false`).
- **Durable resume:** Powered by Effect Workflows in SQLite. Each step and
  repair turn is journaled; outages stop unrecorded so rerunning resumes from
  the interrupted step.
- **Confined repair agents:** Supports Effect AI (default) or optional Pi
  (`repair.harness: "pi"`), with worktree-confined tools (`O_NOFOLLOW`, `.git`
  blocked) and review gates on `carry/review/<id>`.
- **Zero `git` subprocesses:** Reaches repositories strictly through libgit2 via
  [es-git](https://github.com/toss/es-git).

---

## How it works

### Branches

| Branch           | Holds                                                    | Moved by               |
| ---------------- | -------------------------------------------------------- | ---------------------- |
| Control (`main`) | `.carry/config.json` and workflows                       | People                 |
| One per patch    | Upstream, the patch's dependencies, and one patch commit | People, then promotion |
| Published        | Upstream plus every shipped patch, in dependency order   | Promotion only         |

Every patch commit carries a `Patch-Id: <id>` trailer; stack commits also carry
`Patch-Source: <sha>`. The published branch is rebuilt from upstream on every
run, so it never needs a merge and a failed run leaves it untouched.

### Settlements

| Settlement | Meaning                                                                              |
| ---------- | ------------------------------------------------------------------------------------ |
| `Accepted` | Current revision applied and passed its checks.                                      |
| `Adapted`  | Repair engine adapted the current revision and Carry re-checked it.                  |
| `Held`     | Previously published revision ships instead; review-gated adaptations wait on a ref. |
| `Dropped`  | A `droppable` patch (or one depending on it) is left out.                            |
| `Subsumed` | Changes are already in the base; no commit is emitted and dependents keep building.  |

Adaptations wait on `carry/review/<id>` instead of shipping when a patch is
`sensitive`, touches files outside its original paths, or has no check covering
it.

---

## Quick start

### 1. Configure `.carry/config.json` (on your control branch)

```json
{
  "version": 1,
  "upstream": {
    "url": "https://github.com/owner/project.git",
    "branch": "main"
  },
  "fork": { "remote": "origin", "branch": "carry/published" },
  "patches": [
    {
      "id": "theme",
      "branch": "carry/patches/theme",
      "description": "Adds the Catppuccin theme.",
      "verify": [["bun", "test", "test/theme.test.ts"]]
    },
    {
      "id": "theme-picker",
      "branch": "carry/patches/theme-picker",
      "requires": ["theme"],
      "droppable": true
    }
  ],
  "verify": [
    ["bun", "install", "--frozen-lockfile"],
    ["bun", "run", "check"]
  ]
}
```

The published branch, patch branches and generated `carry/review/<id>` branches
must be distinct. A branch cannot also be the directory prefix of another
branch. Strip paths must be relative to the worktree and cannot cross symbolic
links. Run IDs cannot contain `..` or end in `.` or `.lock`.

<details>
<summary>All configuration fields and defaults</summary>

| Field                      | Default  | Meaning                                                                            |
| -------------------------- | -------- | ---------------------------------------------------------------------------------- |
| `patches[].requires`       | `[]`     | Patches this one is built on.                                                      |
| `patches[].droppable`      | `false`  | May be left out when it cannot ship.                                               |
| `patches[].sensitive`      | `false`  | Adapted revisions are proposed on `carry/review/<id>`, never shipped.              |
| `patches[].verify`         | `[]`     | Checks for the patch alone (argument vectors; no shell).                           |
| `patches[].description`    | none     | Patch intent supplied to repair agents.                                            |
| `verify`                   | `[]`     | Checks for the assembled stack.                                                    |
| `checks.environment`       | `[]`     | Extra env vars passed to checks beyond `PATH`, `HOME`, locale, tmp.                |
| `checks.timeoutMinutes`    | `30`     | Max minutes per check or regeneration command.                                     |
| `regenerate[]`             | `[]`     | `{paths, command}` rebuilt instead of merged (e.g. lockfiles).                     |
| `strip[]`                  | `[]`     | Paths/dirs removed from the published tip after checks (e.g. `.github/workflows`). |
| `retention.runs`           | `10`     | Local runs (refs, worktrees, run dirs) kept.                                       |
| `retention.backups`        | `30`     | Remote `refs/carry/backups/*` refs kept.                                           |
| `upstream.authenticate`    | `false`  | Send forge token when fetching upstream too.                                       |
| `repair.model`             | none     | `<provider>/<model>` (`anthropic`, `openai`; Pi also adds `opencode`, `radius`).   |
| `repair.harness`           | `effect` | Repair runtime: `effect` (Effect AI) or `pi` (optional dependency).                |
| `concurrency`              | `1`      | Maximum number of independent patches settling together.                           |
| `checks.sandbox`           | off      | Set to `"bubblewrap"` for isolated Linux checks and regeneration.                  |
| `repair.maxTokens`         | off      | Stop before the next turn at this many reported input and output tokens.           |
| `repair.cost`              | off      | Set `maxUsd`, `inputUsdPerMillion` and `outputUsdPerMillion` together.             |
| `repair.maxHistoryChars`   | off      | Restart a long transcript with the opening request and recent notes.               |
| `repair.priorRuns`         | off      | Include outcomes from up to three recent local manifests.                          |
| `repair.githubDiscussions` | off      | Read public issues and PRs linked from relevant upstream commits.                  |
| `repair.maxTurns`          | `30`     | Max model turns per repair.                                                        |

Carry rejects unknown keys. Keep forge tokens and model keys out of
`checks.environment`. Each provider reads its own key from `ANTHROPIC_API_KEY`,
`OPENAI_API_KEY`, `OPENCODE_API_KEY`, or `RADIUS_API_KEY`.

Bubblewrap requires `/usr/bin/bwrap` and Linux user namespaces. Checks run in
`/work` with a private network and temporary home, read-only system tools and a
writable candidate tree. Put required tools under `/usr` or in the tree. Missing
sandbox support interrupts the run. By default commands run directly as the host
user.

Budgets apply per patch. Carry checks usage after each response, so one call can
exceed a threshold. A missing usage report stops further budgeted turns.
Estimates use your rates, including cached tokens at the input rate, and exclude
failed requests. Use provider controls for a hard spending limit.

</details>

### 2. GitHub Actions

Carry's repository root is a composite action — pin a commit SHA (recommended)
or a major tag (`gkze/carry@v0`). See
[`examples/github/carry.yml`](examples/github/carry.yml) for the complete
two-job nightly workflow:

```yaml
refresh:
  outputs: { run: "${{ steps.refresh.outputs.run }}" }
  steps:
    - uses: actions/checkout@<sha>
      with: { fetch-depth: 0, persist-credentials: false }
    - id: refresh
      uses: gkze/carry@v0
      with: { command: refresh, state: "${{ runner.temp }}/carry" }
    - uses: actions/upload-artifact@<sha>
      if: always()
      with: { name: carry-run, path: "${{ runner.temp }}/carry/runs/" }

promote:
  needs: refresh
  steps:
    - uses: actions/checkout@<sha>
      with: { fetch-depth: 0, persist-credentials: false }
    - uses: actions/download-artifact@<sha>
      with: { name: carry-run, path: "${{ runner.temp }}/carry-run" }
    - uses: gkze/carry@v0
      with:
        command: promote
        manifest: >-
          ${{ runner.temp }}/carry-run/${{ needs.refresh.outputs.run
          }}/manifest.json
        transfer: >-
          ${{ runner.temp }}/carry-run/${{ needs.refresh.outputs.run
          }}/transfer.git
        token: ${{ secrets.CARRY_PUSH_TOKEN }}
```

Refresh emits step summaries, annotations, and outputs (`candidate`, `manifest`,
`transfer`, `run`, `adapted`, `held`, `dropped`, `subsumed`). Promotion outputs
`promotion` (`Promoted` / `AlreadyPromoted`) and `guarantee` (`atomic` /
`checked` / `unchanged`).

To keep one issue updated for held and dropped patches, copy
[`attention.yml`](examples/github/attention.yml) into the fork's
`.github/workflows/` directory. Call it as shown in the file header after a
successful refresh. Only that job needs `issues: write`.

### 3. Command line

```sh
bunx @gkze/carry plan
bunx @gkze/carry refresh -r nightly-1
bunx @gkze/carry promote -m .git/carry/runs/nightly-1/manifest.json
bunx @gkze/carry prune -k 5

bunx @gkze/carry patch new theme      # branch on upstream and dependencies
bunx @gkze/carry patch save theme     # stamp Patch-Id trailer (run from control branch)
bunx @gkze/carry patch check          # validate local patch branches
bunx @gkze/carry patch accept theme -m .git/carry/runs/nightly-1/manifest.json
```

Pruning removes each expired run’s database, refs, reports and worktrees. Use a
fresh run ID after pruning. Carry keeps the original shared database for
recovery of pre-upgrade runs.

Every flag supports both long and short forms (`-C`/`--repository`,
`-c`/`--config`, `-s`/`--state`, `-r`/`--run`, `-m`/`--manifest`,
`-a`/`--require-atomic`, `-t`/`--transfer`, `-k`/`--keep`). Set `CARRY_TOKEN`
for authenticated fetches and atomic GitHub promotion.

### 4. Programmatic API (Effect / TypeScript)

```sh
bun add @gkze/carry
```

Subpath exports: `@gkze/carry/program`, `@gkze/carry/files`,
`@gkze/carry/authoring`, `@gkze/carry/github`, `@gkze/carry/models`,
`@gkze/carry/config`, `@gkze/carry/errors`.

The npm build generates `@gkze/carry/config.schema.json` and
`@gkze/carry/manifest.schema.json` from the same Effect schemas that read those
files. Associate `.carry/config.json` with the config schema in your editor
settings. An inline `$schema` property would fail strict decoding.

The program API expects decoded values. Use `loadConfig` and `loadManifest` for
files and decode external identifiers before calling the engine.

```ts
import * as BunServices from "@effect/platform-bun/BunServices";
import { RunId } from "@gkze/carry/config";
import { loadConfig } from "@gkze/carry/files";
import { selectTransaction } from "@gkze/carry/github";
import { fromToken, publish, refresh } from "@gkze/carry/program";
import { Config, Effect, Schema } from "effect";

const program = Effect.gen(function* () {
  const token = yield* Config.Redacted("CARRY_TOKEN");
  const credentials = fromToken(token);
  const loaded = yield* loadConfig(".carry/config.json");
  const refreshed = yield* refresh({
    config: loaded.config,
    credentials,
    repository: ".",
    run: Schema.decodeUnknownSync(RunId)("nightly-1"),
  });
  const transaction = yield* selectTransaction({
    endpoint: "https://api.github.com/graphql",
    remote: loaded.config.fork.remote,
    repository: ".",
    requireAtomic: true,
    run: refreshed.manifest.run,
    serverUrl: "https://github.com",
    token,
  });
  return yield* publish(
    { ...loaded, manifest: refreshed.manifest, repository: "." },
    transaction,
    credentials,
  );
}).pipe(Effect.provide(BunServices.layer));
```

---

## Repository layout

```text
action.yml               Composite GitHub Action
apps/cli/                CLI host (effect/cli)
apps/github-action/      GitHub Actions host, reports, credentials
packages/carry/          Publishable @gkze/carry package (CLI + Effect API)
packages/domain/         Effect schemas: config, plan, settlements, trailers
packages/engine/         Durable refresh workflow, repair loop, promotion
packages/es-git/         pinned es-git source patches and native build
packages/git/            libgit2 (es-git) adapter
packages/github/         GitHub remote parser and atomic updateRefs transaction
packages/models/         Model/provider wiring (Anthropic, OpenAI, OpenCode, Radius)
packages/pi/             Optional Pi repair-turn adapter
packages/testing/        Real Git repository test fixtures
packages/oxlint-plugin/  Custom lint rules (vendored from gkze/universe)
packages/tsconfig/       Strict TypeScript profile
```

## Development

The attention workflow integration test also requires Bash and `jq` on `PATH`.

Toolchain versions (`bun`, `hk`, `pkl`) are pinned in [`mise.toml`](mise.toml)
with checksums in [`mise.lock`](mise.lock); Git hooks live in
[`hk.pkl`](hk.pkl).

```sh
mise install
mise run hooks       # install pre-commit / pre-push hooks via hk
bun install
bun run check        # typecheck (tsrs), lint, format check, tests
bun run build:npm    # build @gkze/carry
bun run format       # apply Oxfmt
```

Source checkouts need Rust with Cargo, a C/C++ toolchain, Make, Perl, Bash,
curl, tar and patch. Install CMake through mise. The first `bun install`
[builds the native Git binding](packages/es-git/README.md) and caches it
locally. Published packages use prebuilt binaries.

`bun install` generates the GitHub operation codecs locally from the pinned
Octokit schema. Run it again after changing the GraphQL documents or generator
config. Both `check` and `build:npm` reject stale output.

### Read-only Git hooks

Install the pinned tools and dependencies before committing. The hooks use local
checks, disable Bun auto-install and skip TypeScript incremental writes. They
never fix, stage or stash changes. Run `bun run format` or `hk fix` explicitly
to apply fixes.

Pre-commit selects staged paths for formatting and linting and checks the
workspace types for relevant changes. For partially staged files, it reads the
working copy, so unstaged edits can affect the result. Pre-push checks the whole
working tree. CI checks the committed snapshot separately.

### Choosing a test

Start with the lowest tier that can demonstrate the behavior. For example, test
which patches a drop affects with plain values, test ref updates against a
temporary repository, and use a full refresh to prove crash recovery.

| Command                    | Filename                | Scope                                              |
| -------------------------- | ----------------------- | -------------------------------------------------- |
| `bun run test:unit`        | `*.unit.test.ts`        | Deterministic decisions, schemas and virtual time  |
| `bun run test:integration` | `*.integration.test.ts` | Individual adapters, SDK wiring and tool contracts |
| `bun run test:e2e`         | `*.e2e.test.ts`         | Complete workflows, journals and host processes    |

Pre-push runs `bun run check:push` (typecheck, lint, format check and units). CI
runs `bun run check`, which continues through integration and end-to-end tests.
Those suites need Git and hk on `PATH` for temporary fixtures. Tests limit
Effect entity shutdown to one second so interrupted workflows can be tested
without waiting for the production grace period.

[Root lint](oxlint.config.ts) checks test names and follows runtime imports from
unit tests through workspace modules. It restricts dependencies and ambient APIs
across that graph. Higher tiers explain their scope in a leading `// Boundary `
comment. See [AGENTS.md](AGENTS.md) for fixture and isolation rules.

## License

[MIT](LICENSE)
