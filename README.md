# Carry

[![CI](https://github.com/gkze/carry/actions/workflows/check.yml/badge.svg)](https://github.com/gkze/carry/actions/workflows/check.yml)
[![Release](https://img.shields.io/github/v/release/gkze/carry?display_name=tag&sort=semver)](https://github.com/gkze/carry/releases)
[![npm](https://img.shields.io/npm/v/@gkze/carry)](https://www.npmjs.com/package/@gkze/carry)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Bun](https://img.shields.io/badge/runtime-Bun-f9f1e1.svg?logo=bun&logoColor=black)](https://bun.sh)
[![Effect](https://img.shields.io/badge/built%20with-Effect-111827.svg)](https://effect.website)

**Keep a fork's patch stack cleanly applied to its upstream.**

Carry rebuilds a fork from the latest upstream and the patches you maintain. It
checks each patch on its dependencies, optionally asks an agent to repair
failures, and checks the combined stack before a separate job publishes it.

[How it works](#how-it-works) · [Quick start](#quick-start) ·
[Hosted checks](#opt-in-workflow-checks) · [Architecture](docs/architecture.md)
· [Troubleshooting](docs/troubleshooting.md)

---

## Why Carry

- **Zero-trust two-job separation:** `refresh` runs untrusted repository checks
  and repair agents with read-only fork access; `promote` runs no repository
  code, re-derives every commit from upstream + patch branches, and holds the
  only publication token.
- **Atomic, leased GitHub promotion:** Stages objects under
  `refs/carry/staging/<run>/*` and moves every ref in one GraphQL `updateRefs`
  mutation with `beforeOid` leases (fails closed unless
  `require-atomic: false`).
- **Durable resume:** Powered by Effect Workflows in libSQL. Each step and
  repair turn is journaled; outages stop unrecorded so rerunning resumes from
  the interrupted step.
- **Confined repair agents:** Supports Effect AI (default) or optional Pi
  (`repair.harness: "pi"`), with worktree-confined tools (`O_NOFOLLOW`, `.git`
  blocked) and review gates on `carry/review/<id>`.
- **Zero `git` subprocesses:** Reaches repositories strictly through libgit2 via
  [es-git](https://github.com/toss/es-git).

---

## How it works

**Refresh proposes a commit. Promotion updates Git refs. Your fork releases the
product.** A green refresh does not guarantee that a later release build will
pass. Bring the checks that matter into refresh.

```mermaid
flowchart TD
    Inputs["Upstream + patch branches + control config"] --> Settle["Replay and verify each patch"]
    Settle -->|All required patches can ship| Stack["Assemble and check the stack"]
    Settle -->|Required patch cannot ship| Stop["Stop before promotion"]
    Stack -->|No passing stack| Stop
    Stack -->|Pass| Candidate["Apply configured strip paths and write candidate"]
    Candidate --> Promote["Promote from a trusted checkout"]
    Promote -->|Refs updated| Published["Published branch"]
    Published -.-> Release["Optional fork release"]
```

### Branches

| Branch           | Holds                                                    | Moved by               |
| ---------------- | -------------------------------------------------------- | ---------------------- |
| Control (`main`) | `.carry/config.json` and workflows                       | People                 |
| One per patch    | Upstream, the patch's dependencies, and one patch commit | People, then promotion |
| Published        | Upstream plus every shipped patch, in dependency order   | Promotion only         |

In the [example configuration](#quick-start), the picker requires the theme.
Carry verifies the picker on top of the theme, not on top of every other patch.
The control branch supplies instructions, not product commits.

```mermaid
flowchart LR
    U["Upstream tip"] --> T["theme patch"]
    T --> P["theme-picker patch"]
    U --> S1["Replayed theme"]
    S1 --> S2["Replayed picker"]
    S2 --> B["carry/published"]
    C["Control: main"] -.->|Defines order and checks| S1
```

Every patch commit carries a `Patch-Id: <id>` trailer; stack commits also carry
`Patch-Source: <sha>`. The published branch is rebuilt from upstream on every
run. A failed refresh leaves the published branch untouched.

### Settlements

| Settlement | Meaning                                                                              |
| ---------- | ------------------------------------------------------------------------------------ |
| `Accepted` | Current revision applied and passed its checks.                                      |
| `Adapted`  | Repair engine adapted the current revision and Carry re-checked it.                  |
| `Held`     | Previously published revision ships instead; review-gated adaptations wait on a ref. |
| `Dropped`  | A droppable patch is omitted. A required dependent blocks the run.                   |
| `Subsumed` | Changes are already in the base; no commit is emitted and dependents keep building.  |

Adaptations wait on `carry/review/<id>` instead of shipping when a patch is
`sensitive`, lacks checks, or changes files beyond its original paths and
configured rules. A patch with local checks can use
[`jsonRepairs`](docs/architecture.md) to allow specific hash field updates or
exact array entry insertions in a named file.

---

## Quick start

### 1. Configure `.carry/config.json` (on your control branch)

Start with a fork whose `origin` points to the fork, not upstream. Replace the
sample URL, branches, patch IDs and commands with your own. Run
`bunx @gkze/carry plan` to inspect the dependency order. Before refresh, push
each patch branch with its own `Patch-Id` commit to the fork.

Choose where a failure should be handled:

| Scope        | Use it for                                             | If verification fails                                                  |
| ------------ | ------------------------------------------------------ | ---------------------------------------------------------------------- |
| One patch    | A regression the patch owns, such as rendering a theme | Try configured repair, then the published revision, then drop or stop. |
| Whole stack  | Integration, compilation and release budgets           | Optionally isolate and repair, then try eligible omissions or stop.    |
| Fork release | Signing, packaging and publishing                      | The fork can request recovery for a reproducible build failure.        |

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

| Field                        | Default  | Meaning                                                                            |
| ---------------------------- | -------- | ---------------------------------------------------------------------------------- |
| `patches[].requires`         | `[]`     | Patches this one is built on.                                                      |
| `patches[].droppable`        | `false`  | May be left out when it cannot ship.                                               |
| `patches[].sensitive`        | `false`  | Adapted revisions are proposed on `carry/review/<id>`, never shipped.              |
| `patches[].verify`           | `[]`     | Checks for the patch alone (argument vectors; no shell).                           |
| `patches[].description`      | none     | Patch intent supplied to repair agents.                                            |
| `verify`                     | `[]`     | Checks for the assembled stack.                                                    |
| `patches[].workflows.verify` | off      | Nonempty list of hosted workflow filenames for a patch.                            |
| `workflows.verify`           | off      | Nonempty list of hosted workflow filenames for the assembled stack.                |
| `checks.environment`         | `[]`     | Extra env vars passed to checks beyond `PATH`, `HOME`, locale, tmp.                |
| `checks.timeoutMinutes`      | `30`     | Max minutes per check or regeneration command.                                     |
| `regenerate[]`               | `[]`     | `{paths, command}` rebuilt instead of merged (e.g. lockfiles).                     |
| `strip[]`                    | `[]`     | Paths/dirs removed from the published tip after checks (e.g. `.github/workflows`). |
| `retention.runs`             | `10`     | Local runs (refs, worktrees, run dirs) kept.                                       |
| `retention.backups`          | `30`     | Remote `refs/carry/backups/*` refs kept.                                           |
| `upstream.authenticate`      | `false`  | Send forge token when fetching upstream too.                                       |
| `repair.stack`               | off      | Isolate a failed stack check and attempt one patch repair before fallback.         |
| `repair.downstream`          | off      | Standalone build or test commands for recovery from a failed promotion.            |
| `repair.model`               | none     | `<provider>/<model>` (`anthropic`, `openai`; Pi also adds `opencode`, `radius`).   |
| `repair.harness`             | `effect` | Repair runtime: `effect` (Effect AI) or `pi` (optional dependency).                |
| `concurrency`                | `1`      | Maximum number of independent patches settling together.                           |
| `checks.sandbox`             | off      | Set to `"bubblewrap"` for isolated Linux checks and regeneration.                  |
| `repair.maxTokens`           | off      | Stop before the next turn at this many reported input and output tokens.           |
| `repair.cost`                | off      | Set `maxUsd`, `inputUsdPerMillion` and `outputUsdPerMillion` together.             |
| `repair.maxHistoryChars`     | off      | Restart a long transcript with the opening request and recent notes.               |
| `repair.priorRuns`           | off      | Include outcomes from up to three recent local manifests.                          |
| `repair.githubDiscussions`   | off      | Read public issues and PRs linked from relevant upstream commits.                  |
| `repair.progressTurns`       | off      | Extra turn cap for resolving conflict files.                                       |
| `repair.maxTurns`            | `30`     | Base model turns per repair.                                                       |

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

#### Opt-in workflow checks

Follow the [hosted verification walkthrough](docs/hosted-verification.md) for a
sandbox refresh and a separate, trusted promotion. If you only need local
commands, skip to [GitHub Actions](#2-github-actions).

Run `carry workflows list` to list files on the configured GitHub.com upstream
branch. This lists files, not dispatch eligibility. Add the following field
inside a patch to check its revision, or at the top level to check the assembled
stack before stripping paths:

```json
{ "workflows": { "verify": ["ci.yml", "rust.yaml"] } }
```

Local commands run first. A failed patch workflow supplies its run URL and
bounded failed-job output to normal repair and fallback. A repaired revision
must pass again. By default stack failures use the existing drop-or-reject
policy. Select a workflow at both levels if you need both guarantees.

Run hosted verification from a separate private GitHub.com repository that is
not a fork. On its refresh step set `CARRY_WORKFLOW_REPOSITORY` to
`${{ github.repository }}` and `CARRY_WORKFLOW_TOKEN` to `${{ github.token }}`.
Grant that job Actions and Contents write access **only in the sandbox**. Use
separate read-only credentials for the fork. Both the fork remote and upstream
must identify GitHub.com repositories. Ordinary local refresh without the
sandbox token cannot run hosted checks.

Carry checks the token's Actions bot identity and sandbox metadata before
staging. A PAT or another app would allow unselected push workflows to run.
GitHub documents
[which events the built-in token suppresses](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow).
The sandbox receives unpublished history. Keep it free of privileged runners,
deployment credentials, automatic downstream jobs and secrets available to
candidate workflows. Each selected workflow must support `workflow_dispatch` on
the sandbox default branch and candidate without required inputs and must check
out the dispatched ref. Preinstall the workflow definitions there: GitHub may
refuse changes to workflow files with the built-in token.

Carry stages a unique `carry/verify/` branch per check, records its run ID in
the run journal, and checks the branch, workflow, event and SHA. Completed
passes, failures and definitive dispatch rejections attempt leased cleanup. On
interruption, preserve the journal and resume the same run. If dispatch is
uncertain, Carry looks for a unique matching run instead of submitting again. A
rejected dispatch needs a new run after correction. Inspect abandoned refs
before removing them. The check timeout applies separately to each workflow.
Programmatic callers supply a `verifier` to `refresh`; missing verifiers stop
configured checks rather than skipping them.

### 2. GitHub Actions

For **local command checks**, copy
[the nightly workflow](examples/github/carry.yml) to
`.github/workflows/carry.yml` on the fork's control branch. Pin both Carry steps
to the same reviewed commit. Configure `CARRY_PUSH_TOKEN` for promotion only.
The example checks out the fork twice, with persisted credentials disabled.
Refresh uploads the run directory. Promotion downloads it into a fresh job and
verifies the manifest and transfer before moving refs.

This workflow does not grant sandbox write access. Do not add a fork write token
to refresh to enable [hosted verification](docs/hosted-verification.md).

Refresh emits step summaries, annotations, and outputs (`candidate`, `manifest`,
`transfer`, `run`, `adapted`, `held`, `dropped`, `reviews`, `subsumed`). When a
blocked refresh still produced review-gated adaptations, it writes
`reviews.json` and `transfer.git` and sets `reviews` so promotion can publish
`carry/review/<id>` and `carry/review-base/<id>` without moving the published
branch. Promotion outputs `promotion` (`Promoted` / `AlreadyPromoted`),
`guarantee` (`atomic` / `checked` / `unchanged`), and `reviews`.

To keep one issue updated for held and dropped patches, copy
[`attention.yml`](examples/github/attention.yml) into the fork's
`.github/workflows/` directory. Call it as shown in the file header after a
successful refresh. Only that job needs `issues: write`.

To open and update one pull request per review-gated adaptation (comparing
`carry/review/<id>` against `carry/review-base/<id>` so the diff shows only the
adapted patch commit), copy [`review-prs.yml`](examples/github/review-prs.yml)
into `.github/workflows/` and call it after `promote`. Only that job needs
`pull-requests: write`. To accept a review PR directly from GitHub by commenting
`/carry accept` (or `/carry accept <sha>`), also copy
[`review-accept.yml`](examples/github/review-accept.yml) into
`.github/workflows/`; it verifies the owner comment, PR metadata, and review ref
SHA before atomically advancing the patch branch with `CARRY_PUSH_TOKEN`,
closing the PR, and dispatching a fresh Carry run.

### 3. Command line

```sh
bunx @gkze/carry plan
bunx @gkze/carry refresh -r nightly-1
# In a separate trusted checkout, after transferring the run directory:
bunx @gkze/carry promote --require-atomic \
  -m /handoff/nightly-1/manifest.json -t /handoff/nightly-1/transfer.git
# Back in the refresh checkout:
bunx @gkze/carry prune -k 5

bunx @gkze/carry patch new theme      # branch on upstream and dependencies
bunx @gkze/carry patch save theme     # stamp Patch-Id trailer (run from control branch)
bunx @gkze/carry patch check          # validate local patch branches
bunx @gkze/carry patch accept theme -m .git/carry/runs/nightly-1/manifest.json
```

Pruning removes each expired run’s database, refs, reports and worktrees. Use a
fresh run ID after pruning. Carry keeps the original shared database for
recovery of pre-upgrade runs.

Common flags include `-C`/`--repository`, `-c`/`--config`, `-s`/`--state`,
`-r`/`--run`, `-m`/`--manifest`, `-a`/`--require-atomic`, `-t`/`--transfer`, and
`-k`/`--keep`. Scope `CARRY_TOKEN` to each process. Use read-only access during
refresh and a fork write token only during promotion. Unlike the Action, the CLI
requires `--require-atomic` to refuse a non-atomic fallback.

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

These are **separate entry points** for a local-check configuration. Use the
same reviewed config in both jobs. The examples use Bun, Effect and
`@effect/platform-bun`. Decode file inputs with `loadConfig` and `loadManifest`.

**Refresh job.** Set `CARRY_RUN` to a new run identity or the identity of an
interrupted local run. Supply only a read token. Transfer the directory
containing the returned manifest and bare repository, not the entire checkout.

```ts
import * as BunServices from "@effect/platform-bun/BunServices";
import { RunId } from "@gkze/carry/config";
import { loadConfig } from "@gkze/carry/files";
import { fromToken, refresh } from "@gkze/carry/program";
import { Config, Effect, Schema } from "effect";

const job = Effect.gen(function* () {
  const { config } = yield* loadConfig(".carry/config.json");
  const run = yield* Schema.decodeEffect(RunId)(
    yield* Config.String("CARRY_RUN"),
  );
  return yield* refresh({
    config,
    credentials: fromToken(yield* Config.Redacted("FORK_READ_TOKEN")),
    repository: ".",
    run,
  });
});
const { file, transfer } = await Effect.runPromise(
  job.pipe(Effect.provide(BunServices.layer)),
);
console.log(file, transfer);
```

**Promotion job.** Start in a clean, trusted control checkout. Mount the
transferred run directory at `/handoff`. Do not execute code from it.

```ts
import * as BunServices from "@effect/platform-bun/BunServices";
import { loadConfig, loadManifest } from "@gkze/carry/files";
import { selectTransaction } from "@gkze/carry/github";
import { fromToken, publish } from "@gkze/carry/program";
import { Config, Effect } from "effect";

const job = Effect.gen(function* () {
  const loaded = yield* loadConfig(".carry/config.json");
  const manifest = yield* loadManifest("/handoff/manifest.json");
  const token = yield* Config.Redacted("CARRY_PUSH_TOKEN");
  const transaction = yield* selectTransaction({
    endpoint: "https://api.github.com/graphql",
    remote: loaded.config.fork.remote,
    repository: ".",
    requireAtomic: true,
    run: manifest.run,
    serverUrl: "https://github.com",
    token,
  });
  return yield* publish(
    { ...loaded, manifest, repository: ".", transfer: "/handoff/transfer.git" },
    transaction,
    fromToken(token),
  );
});
await Effect.runPromise(job.pipe(Effect.provide(BunServices.layer)));
```

---

### Patch authoring from a fork checkout

Use an installed `carry` and set `CARRY_PATCH_CONFIG` to the absolute path of a
trusted control checkout's `.carry/config.json`. Keep that file available when
switching branches. Run `carry patch check -c "$CARRY_PATCH_CONFIG"` once to
cache upstream. This may also report missing local patch branches.

To add the configured trailer before signing, set a repository-local alias. It
stops on a detached HEAD or an unconfigured branch.

```sh
git config --local alias.patch-commit '!f() {
  t=$(carry patch trailer -c "$CARRY_PATCH_CONFIG") &&
    git commit --trailer "$t" "$@"
}; f'
git patch-commit -m 'Adjust the desktop header'
```

Install [the pre-push example](examples/git/pre-push) in the fork's active hooks
directory as an executable. If you already use a hook, pass the same stdin to
each check. The hook validates the exact objects going to configured destination
branches, including pushes from HEAD. It skips deletions and unrelated refs. It
reads the cached upstream ref without fetching or editing the checkout. Use
`--upstream-ref refs/remotes/upstream/main` for a different local baseline.
Refresh stale refs outside the hook. CI still checks the latest upstream and the
entire stack.

For a missing or duplicate trailer, amend the single patch commit before
pushing. `carry patch save` rewrites the local tip and does not preserve a
commit signature. Use a signed amend when signatures are required.

### Local and remote journals

Carry uses Turso's libSQL client through Effect SQL. Local runs work offline
with the existing SQLite files and need no credentials or conversion.

For remote persistence, supply both `CARRY_TURSO_URL` (a bare
`libsql://database-name.turso.io` URL) and `CARRY_TURSO_AUTH_TOKEN` to the CLI
or the refresh step's environment. Use a dedicated empty database per run and
one active runner. A run stays bound to the same database, and the database
records its run identity before the workflow starts. Rotate the token without
changing the URL. Treat the journal as sensitive because it contains workflow
inputs, repair messages and check output.

For a retry on an ephemeral runner, restore the checkout at the same path,
including Git objects, Carry refs and the state directory. Remote SQL stores the
journal only. Pruning retires local state. Delete remote databases separately
after their recovery window.

### Incremental conflict repair

Set `repair.progressTurns` to allow extra turns for measurable progress. For
example, with `maxTurns: 30` and `progressTurns: 12`, clearing markers from six
original conflict files raises the limit to 36 turns. The ceiling is 42. Carry
journals the remaining paths with each snapshot, shows the agent up to five at a
time, and counts only new lows in the remaining file count. Reintroducing and
clearing the same conflict earns no further turns. Token and cost limits still
apply. Final checks still scan the full change. Omit the option to keep the
original fixed turn limit.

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

## Stack and downstream recovery

Set `repair.stack` to true to try a failed stack command or hosted workflow
against each accepted revision and its dependency base. Checks must be
self-contained. Carry retries one patch when exactly one reproduces the exit
status and passes without the patch. The agent sees the isolated diagnostics.
Carry applies the usual scope and sensitivity rules, settles dependents again
and checks the whole stack. Ambiguous failures fall back to omission or
rejection. This can run an expensive check several times.

For post-promotion failures, configure `repair.downstream` with a nonempty list
of reproducible checks, for example `[["cargo", "check", "--locked"]]`. In the
trusted control workflow, gate a second refresh on failure of the designated
build job. Download the original run artifact and pass its `manifest.json` as
the refresh action's `manifest` input with a fresh `run`. Keep refresh read-only
and promote its new artifact in a separate job. A programmatic host can pass the
original manifest as `failed` to `refresh`.

Recovery requires the same published tip, configuration, upstream and assembled
commits. It runs the extra checks before stripping paths. A passing unchanged
revision, stale input or recovery of a recovery stops. Only trigger a new
release for a successful new promotion. Keep signing, publishing, infrastructure
failures and release credentials outside the repair job.
