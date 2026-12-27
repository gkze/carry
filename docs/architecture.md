# Architecture

[Overview](../README.md) · [Settlement](#patch-settlement) ·
[Dispatch recovery](#hosted-workflow-recovery) · [Promotion](#promotion) ·
[Repair](#repair) · [Decisions](#decisions) ·
[Troubleshooting](troubleshooting.md)

Read the settlement diagram to see **which revision ships**. Read the promotion
diagram to see **who may publish it**. Release automation belongs to the fork,
outside both decisions.

## What Carry owns

Carry owns one invariant: **the published branch is upstream plus exactly the
patches that can ship, each in the revision this run settled, and nothing else
moves it.** Everything else serves that invariant:

- [`packages/domain`](../packages/domain) is the vocabulary. The configuration
  schema, the patch plan, settlements, the manifest, and the repair contract are
  Effect schemas. Hosts decode them once at their trust boundary.
- [`packages/git`](../packages/git) is the only path to repositories. It uses
  libgit2 through [es-git](https://github.com/toss/es-git); no `git` process
  runs. libgit2 owns revision, merge, and cherry-pick semantics. Carry owns a
  strict trailer subset (see [trailers](../packages/domain/src/trailers.ts)),
  because the bindings expose no trailer parser.
- [`packages/github`](../packages/github) handles workflow discovery, sandbox
  verification and GitHub promotion.
- [`packages/engine`](../packages/engine) runs the refresh as a durable Effect
  workflow, including the repair loop and its tools, and owns promotion. Agent
  runtimes plug into the loop through the
  [`RepairAgent`](../packages/engine/src/repair/agent.ts) port.
- [`packages/pi`](../packages/pi) runs repair turns on the Pi agent runtime;
  [`packages/models`](../packages/models) builds the agent a policy names.
- [`apps/`](../apps) are hosts. They translate their surface (flags, step
  environment) into the shared [program](../packages/engine/src/program.ts) and
  render its results. No host makes a maintenance decision.

## Refresh workflow

[`refresh.ts`](../packages/engine/src/refresh/refresh.ts) defines
`CarryRefresh`, keyed by run ID and configuration digest:

1. **capture** fetches upstream, the published tip, and every patch branch into
   run-owned refs (`refs/carry/runs/<run>/…`). It checks that each patch branch
   carries exactly one own commit above upstream and its dependencies. Commits
   are matched by their `Patch-Id` lineage
   ([`lineage.ts`](../packages/engine/src/lineage.ts)), not by reachability, so
   a patch based on an upstream that was later force-pushed still settles, and
   the run reports `upstreamRewritten`.
2. **settle/\<id\>**, once per patch after its dependencies, builds the patch's
   base (upstream plus its dependencies' shipped commits, skipping `Subsumed`
   dependencies), then tries in order:
   - the current revision (settling as `Subsumed` when replaying produces no
     diff against its base, emitting no commit while letting dependents keep
     building on that base);
   - a repair;
   - the published revision (also settling as `Subsumed` if its replay produces
     no diff against the base);
   - dropping the patch, or failing the run.
3. **assemble** replays every shipped commit onto upstream, runs the stack
   checks, and returns the manifest. When a commit conflicts with the stack, it
   drops that patch, or an earlier droppable patch touching the same paths; when
   the stack checks fail, it tries leaving out droppable patches, latest first.
   A non-droppable patch whose dependency is dropped fails the run. After the
   stack checks pass, if `strip` is configured and matches any paths in the tip,
   `assemble` removes them in one deterministic trailing commit
   (`carry: strip configured paths`) authored and committed by Carry at
   upstream's commit time. [`lineage.ts`](../packages/engine/src/lineage.ts)
   skips that trailing strip commit when reading a stack's patch commits.

### Patch settlement

A patch starts from upstream plus its shipped dependencies. The diagram assumes
those dependencies are available. A dropped dependency forces a droppable
dependent out and blocks a required one. Assembly may still remove eligible
patches after individual settlement.

```mermaid
stateDiagram-v2
    [*] --> Current
    Current --> Accepted: Applied and verified
    Current --> Subsumed: Already in base
    Current --> Repair: Conflict or failed check
    Repair --> Adapted: Verified and within policy
    Repair --> Previous: Unavailable, rejected or needs review
    Previous --> Held: Published revision passes
    Previous --> Subsumed: Already in base
    Previous --> Omit: Missing or cannot ship
    Omit --> Dropped: Droppable
    Omit --> Blocked: Required
```

`Blocked` means refresh fails, not a sixth settlement. A review proposal can
accompany a fallback. It is not a shipped commit. An infrastructure outage
interrupts the activity rather than settling the patch.

A replay that conflicts only in paths a `regenerate` rule covers restores those
paths to the base and runs the rule's command, then records the regenerated
paths in the settlement.

With `concurrency` above one, settlement runs in batches. Every patch has its
own worktree. A batch waits for all earlier batches, and assembly always uses
plan order. Cache updates are serialized. Keep the default of one when checks
share writable state outside their worktrees.

Checks and regeneration commands run with an allowlisted environment (`PATH`,
`HOME`, locale, temporary directory, and `checks.environment`), a time limit,
and the last 16 KB of output kept. A result is cached in
`<state>/cache/checks.json` by commit, commands, and check policy, so an
unchanged patch is not checked again; the cache only skips work and is never
trusted by promotion.

Hosted checks run after local verification. Carry requires a private non-fork
sandbox distinct from the fork and upstream, authenticated as GitHub Actions.
This uses GitHub’s built-in event suppression rather than a PAT that could start
unrelated jobs. See [sandbox requirements](../README.md#opt-in-workflow-checks).
Within the run journal, a receipt per repository, commit and workflow records
the branch before staging, intent before dispatch and the run ID on success.
Only the same receipt serializes dispatch. Resume reconciles the staged ref or
looks up a unique run after an uncertain POST. An explicit rejection records
terminal failure before cleanup. A rejected request is not dispatched again.

The host holds a lock on the state directory for the whole run and records each
run's configuration digest; a run identity reused under another configuration is
refused. After each settlement batch it writes `runs/<run>/progress.json`, and
each repair writes `runs/<run>/repairs/<id>.json`, so a failed run explains how
far it got. Runs beyond `retention.runs` are pruned afterwards. Only real run
directories with a valid run ID and a regular `config` marker containing a valid
run marker count toward retention. Unknown entries and links stay in place.
Refresh and pruning refuse linked `runs` or `worktrees` roots. Refresh also
rejects a linked run directory or marker. Pruning removes the marker last so the
next pass can find and finish an interrupted cleanup.

### Hosted workflow recovery

[Dispatch](../packages/github/src/workflows.ts) uses a receipt in
`journals/<run>/workflows/` keyed by normalized sandbox name, workflow file and
exact commit. The receipt protects submission, not the result. Carry still
[checks run identity](../packages/engine/src/workflow-policy.ts) against the
branch, SHA, event and workflow path before using the conclusion.

```mermaid
flowchart TD
    Read{"Receipt state?"} -->|Missing| Save["Save nonce and prepared state"]
    Save --> Ref
    Read -->|Prepared| Ref{"Staged branch?"}
    Ref -->|Missing| Create["Create with an absence lease"]
    Ref -->|Same commit| Intent["Record dispatch intent"]
    Create --> Intent
    Ref -->|Other commit| Stop["Stop and inspect"]
    Intent --> Send["Dispatch once"]
    Send -->|Run ID| Record["Record submitted ID"]
    Send -->|Definitive rejection| Reject["Record rejection and attempt cleanup"]
    Send -->|Uncertain response| Pause["Interrupt and retain receipt"]
    Pause -->|Resume| Find
    Read -->|Dispatching| Find{"Exactly one matching run?"}
    Find -->|Yes| Record
    Find -->|No| Stop
    Read -->|Rejected| Reject
    Read -->|Submitted| Watch["Observe recorded run"]
    Record --> Watch
    Watch -->|Verified terminal result| Clean["Attempt leased cleanup"]
    Watch -->|Identity mismatch| Stop
```

If the process exits after recording intent but before sending, a lookup may
find nothing. Carry deliberately stops rather than risking duplicate work. A
verified failure is check feedback. A cancelled, skipped or timed-out run does
not count as a pass or a patch failure. See
[recovery steps](troubleshooting.md#hosted-checks).

### Outages

A failure caused by the environment (a fetch that cannot reach the network, a
check program that cannot start, a model provider that stays down after retries)
is not an outcome to record. The step calls
[`outage`](../packages/engine/src/outage.ts), which reports the reason to the
host and blocks. The host races the workflow against that report, interrupts the
workflow, and fails with `RunInterrupted`. Nothing is journaled for the stopped
step, so repeating the run after fixing the cause retries it. Genuine defects
are not outages; they fail the run at once.

New local runs use `journals/<run>/journal.db` outside the artifact directory.
Pruning clears that directory and leaves an empty `pruned/<run>` marker to
prevent reuse. Runs with the original plain digest marker still use the shared
`journal.db`, which pruning leaves intact for recovery.

Each step is an `Activity`. Its result is journaled in libSQL
(`ClusterWorkflowEngine` over `SingleRunner` with SQL runner storage), so
executing the same run again replays recorded results instead of redoing work.
Every step starts by resetting its worktree from recorded object names. Resuming
therefore never depends on what an interrupted step left on disk.

Replayed commits keep their author and message. The committer is fixed to Carry
at the upstream tip's time, and libgit2 neither signs nor runs hooks. A patch
commit carries only `Patch-Id`; a stack commit also carries `Patch-Source`, the
patch commit it was replayed from, which is what promotion advances the patch
branch to. An unchanged upstream therefore reproduces both the patch commits and
the published stack exactly, and promotion becomes a no-op.

A run is keyed by its identity and the digest of its configuration, and its
worktrees are scoped by run. A journal resumes only in the checkout that wrote
it: activity results name objects that exist only in that object store.

## Promotion

```mermaid
sequenceDiagram
    participant F as Fork and upstream
    participant R as Refresh
    participant S as Private sandbox
    participant P as Trusted promotion
    F->>R: Read branches and objects
    opt Hosted verification selected
        R->>S: Stage candidate with sandbox token
        R->>S: Dispatch selected workflow
        S-->>R: Run identity, verdict and diagnostics
    end
    R-->>P: Untrusted manifest and transfer repository
    P->>F: Fetch authoritative refs independently
    F-->>P: Current tips and lineage
    P->>P: Reconstruct stack and verify policy
    alt Candidate and leases valid
        P->>F: Update fork refs with publication credential
    else Invalid or stale
        P-->>P: Refuse publication
    end
```

This shows the atomic GitHub path. The sandbox token can write only to the
verification repository. The fork publication credential belongs in a different
trusted job or process. Promotion checks the provenance and shape of the
proposed commits, not an independent attestation of CI success. It does not run
candidate code or replay release jobs.

[`promote.ts`](../packages/engine/src/promote/promote.ts) trusts nothing the
refresh wrote, because refresh runs repository code that could rewrite a
manifest, the journal, or the object store:

- the manifest must cover the plan and carry the current configuration digest;
- promotion fetches upstream, the published branch, and every patch branch
  itself, with the forge token, and refuses an upstream that is not the fetched
  one or its ancestor;
- [`derive.ts`](../packages/engine/src/derive/derive.ts) re-derives every
  published commit. An accepted or held patch is replayed from its branch's
  lineage with Carry as committer at the upstream time, which reproduces the
  commit exactly. An adapted revision cannot be reproduced without the model, so
  it must sit on its derived base and change only paths its patch changed. A
  `Subsumed` patch is replayed from its branch's lineage onto its derived base
  and must produce no change; it emits no commit, its patch branch is left
  untouched, and dependents build on that base. Regenerated content is accepted
  only in conflicted paths a rule covers. The stack is then re-assembled from
  the shipped commits, `strip` is applied through the same deterministic commit
  step, and the result must equal the candidate. Dropped patches must be
  droppable or depend on a dropped patch;
- the published branch must still be at the value the run observed, or already
  at the candidate.

Refresh writes the candidate's objects to a bare transfer repository
(`runs/<run>/transfer.git`), so promotion can run in a separate job with a fresh
checkout and the only token that can publish to the fork.

For checked transactions, Carry confirms the observed predecessor under
`refs/carry/transitions/<encoded-branch>/<candidate>` before moving publication.
Preparing the next transition retains the current tip’s predecessor until
publication advances. The candidate itself denotes first publication. A retry
uses this evidence, not the manifest alone, to restore rollback history. This is
a separate step, not an atomicity guarantee. A missing run marker also cannot
authorize reuse of populated run, journal or worktree directories.

Promotion moves the published branch, a backup ref of the replaced tip
(`refs/carry/backups/<time>-<sha>`, pruned beyond `retention.backups`), each
accepted or adapted patch branch, and each review branch through a
[`RefTransaction`](../packages/engine/src/transaction.ts). A ref already at its
target is skipped, so an interrupted promotion can be repeated, and promoting
the published stack again is a successful no-op.

| Transaction                                     | Guarantee | How                                                                                                                                                                                                                                                             |
| ----------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [GitHub](../packages/github/src/transaction.ts) | `atomic`  | Push objects to run-scoped `refs/carry/staging/<run>/*` refs, then one `updateRefs` GraphQL mutation moves every ref with a `beforeOid` lease. GitHub applies all of it or none. Carry reads every ref back afterwards and deletes the staging refs either way. |
| [Direct](../packages/engine/src/transaction.ts) | `checked` | Re-read every ref, refuse if one moved, then push. libgit2 has no atomic push, and its negotiation callback cannot abort a push, so a concurrent update between the read and the push is not detected and a partially rejected push can move some refs.         |

Hosts choose with [`selectTransaction`](../packages/github/src/select.ts):
GitHub when the fork remote is on the GitHub server and a token is present,
otherwise direct, unless atomicity is required (the Action's default), in which
case promotion fails closed. The promotion result reports which guarantee
applied.

`@effect/graphql-generator` derives the operation documents, variables and
result schemas from
[Carry's operations](../packages/github/graphql/operations.graphql) and the
pinned Octokit schema at install time. Carry maps `GitObjectID` to `Sha` and
handles GraphQL errors before decoding the result, so a rejected lease stays
distinct from a forge outage even when GitHub returns null data.

## Repair

```mermaid
flowchart TD
    Failure["Conflict or failed patch check"] --> Agent{"Repair available?"}
    Agent -->|No| Fallback["Try published revision"]
    Agent -->|Yes| Turn["Restore snapshot and run a budgeted turn"]
    Turn -->|Decline or fail| Fallback
    Turn -->|Continue within budget| Turn
    Turn -->|Submit or final eligible turn| Inspect{"Nonempty and marker-free?"}
    Inspect -->|No| Fallback
    Inspect -->|Yes| Check["Commit revision and verify locally, then remotely if configured"]
    Check -->|Failed check| Budget{"Another turn allowed?"}
    Budget -->|Yes, return diagnostics| Turn
    Budget -->|No| Fallback
    Check -->|Pass| Review{"Review required?"}
    Review -->|Yes| Proposal["Record proposal for promotion"]
    Proposal --> Fallback
    Review -->|No| Adapted["Ship adapted revision"]
```

The agent's `run_checks` tool sees the editable worktree. It reports local
results and pending hosted workflows separately. Only submission checks a
committed snapshot remotely. A passing tool call cannot approve adoption.

Repair is an agent loop expressed as workflow steps. Carry owns the loop, the
opening prompt, the tools, the worktree, the time limit, the retries, and what a
response means. An agent runtime behind the
[`RepairAgent`](../packages/engine/src/repair/agent.ts) port owns one model
turn: it sends the conversation, runs the model's tool calls through Carry's
toolkit, and returns the conversation in its own JSON format. The workflow
journals that JSON, so a runtime keeps no state between turns and needs no
durability of its own.

`repair.harness` picks the runtime, and
[`@carry/models`](../packages/models/src/agent.ts) builds it for the model
`repair.model` names (`<provider>/<model>`, where `provider` is `anthropic`,
`openai`, `opencode`, or `radius`), with the provider's API key from the host's
environment (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENCODE_API_KEY`, or
`RADIUS_API_KEY`):

- `effect` (the default): [Effect AI](../packages/engine/src/effect-agent.ts),
  one `generateText` call per turn, the conversation journaled as an encoded
  `Prompt`. Supports `anthropic` and `openai`; naming `opencode` or `radius`
  with `repair.harness = "effect"` fails up front as `ModelUnavailable`.
- `pi`: [Pi](../packages/pi/src/agent.ts) (`pi-agent-core` and `pi-ai`), with
  [`providers.ts`](../packages/pi/src/providers.ts) wiring `anthropic`,
  `openai`, `opencode`, and `radius`. Each turn builds a Pi agent from the
  journaled transcript, ends it after the model's first answer with
  `finishTurn`, and returns Pi's transcript. Carry's Effect toolkit is handed to
  Pi as JSON Schema tools whose calls run back through the toolkit, so both
  runtimes run the same confined tools. The model must be in Pi's built-in
  catalog. Pi exposes message types without runtime codecs, so
  [the adapter](../packages/pi/src/transcript.ts) checks the journal against
  handwritten Effect schemas in place to preserve provider extensions.

When a patch's current revision conflicts or fails its checks,
[`settle/<id>`](../packages/engine/src/settle.ts) returns `NeedsRepair`. It
holds the failure, the gathered context, and a snapshot commit of the failed
worktree, conflict markers included. The workflow then runs:

1. **`repair/<id>/<n>`**, one activity per model turn
   ([`repair/turn.ts`](../packages/engine/src/repair/turn.ts)). A turn resets
   the patch's worktree to the previous snapshot, then asks the agent runtime
   for one turn with the conversation so far and Carry's
   [toolkit](../packages/engine/src/repair/tools.ts). It records the extended
   conversation and a new snapshot commit. `finish` submits the snapshot,
   `decline` gives up on it, and at most `repair.maxTurns` turns run. A reply
   with text but no tool call, or one cut off by the output limit, gets a
   reminder on the next turn instead of ending the repair.
2. **`adopt/<id>/<n>`** restores a submitted snapshot. Empty changes and
   unresolved markers are rejected. `run_checks` reports local results and
   pending workflows separately. Adoption commits the revision, runs both kinds
   of check and journals the verdict. A failed check returns diagnostics to the
   next turn if the remaining budget permits.
3. **`conclude/<id>`** ([`conclude.ts`](../packages/engine/src/conclude.ts))
   settles the recorded verdict. A pass ships `Adapted`. It is proposed for
   review instead when the patch is sensitive, when the revision changes paths
   outside the patch and its regeneration or JSON repair rules, or when no check
   covers it. Anything else holds the patch with the reason.

A patch can declare `jsonRepairs` for exact repository paths. Every rule
requires patch-level verification. A `hex` rule names nested object `keys` and
permits only a same-width lowercase hexadecimal substitution. The patch check
must verify the value against its inputs. An `insert` rule supplies the exact
`entry` to add to a root array and a string identity field `key` that must be
new. Both require ordinary non-executable UTF-8 files in compact or two-space
JSON with unchanged formatting. Refresh and promotion compare the Git trees
independently. The constraints still apply to adaptations after the file becomes
part of the patch.

Because turns are activities, a resumed run replays completed turns from the
journal without repeating completed calls. Because each turn restores its
worktree from a snapshot commit, a crash mid-turn loses only that turn.

The toolkit offers `read_file`, `list_files`, `search_text`, `write_file`,
`replace_in_file`, `run_checks`, `finish`, and `decline`. A path must be
relative and is refused if it leaves the worktree or names `.git` in any case at
any depth. Reads may follow a symbolic link only to a target inside the
worktree; writes never follow one (`O_NOFOLLOW`). Tool failures, including
unknown tools and invalid parameters, go back to the model as results. Each turn
sends only the new messages to the runtime, which journals them; the history is
rebuilt from the journal. A provider failure is retried with backoff; when
retries run out, the run stops as an outage.

The first turn's prompt carries the
[context](../packages/engine/src/repair/context.ts) as JSON:

- the patch's intent;
- its revision's message and diff;
- the upstream commits since the revision's own base that touch its paths;
- the failure: conflict paths, or a check's command, exit status, and output;
- the checks the result must pass.

The `search_text` tool searches for a single literal line fragment within a
relative file or directory. Results include line and column numbers and indicate
whether traversal hit a limit. It skips binary and oversized files.

Every source carries a coverage of `complete`, `partial`, or `unavailable`, so
the model cannot mistake an absent source (upstream discussions, prior runs) for
an empty one.

The CLI and Action can opt into public GitHub context with
`repair.githubDiscussions`. Carry reads up to three distinct local `#123`
references from upstream subjects through the public issues API. It sends no
credentials and includes at most 1,000 characters per issue or pull request.
`repair.priorRuns` reads settlement tags from the three most recently modified
local run directories excluding this one. These sources are partial and recorded
with the settlement. Fresh CI runners have no prior local manifests.

With `repair.maxHistoryChars`, the next turn after a transcript exceeds the
configured serialized length starts from the original request, the previous
snapshot and up to 2,048 characters of recent notes. Usage is journaled
separately, so resetting the transcript or replaying a run preserves the
per-patch token and cost counters.

## Decisions

| Decision               | Chosen                                                                               | Strongest alternative                                         | Why                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Patch representation   | One branch per patch, one own commit, `Patch-Id` trailer, with a registry in config  | A linear commit range on the published branch                 | Per-patch identity, dependencies, and hold/drop policy need a stable unit. A range has no identity beyond commit messages.                                                                                                                                                                                                                                                                     |
| Branch layout          | Control on `main`, published branch rebuilt each run                                 | Controls carried as commits on the published branch           | Removes control-commit carry and its conflict class. A failed run never strands the published branch.                                                                                                                                                                                                                                                                                          |
| Orchestration          | Effect workflow journaled in libSQL, one process                                     | Coordinator dispatching per-patch GitHub workflows            | Durable resume and step identity without tying the engine to one forge. Parallel executors can be added behind the same activities.                                                                                                                                                                                                                                                            |
| Git access             | libgit2 through es-git 0.7.0                                                         | `@napi-rs/simple-git`; the `git` CLI                          | es-git exposes cherry-pick, merge, revwalk, worktrees, fetch, and push. simple-git has no cherry-pick or merge. The CLI was ruled out. Carry extends the binding at build time and isolates remaining workarounds inside `@carry/git`.                                                                                                                                                         |
| Atomic promotion       | GitHub `updateRefs` with `beforeOid` leases                                          | libgit2 push with a negotiation-callback lease                | Probed: an exception in `pushNegotiation` does not abort the push, so libgit2 cannot enforce a lease or atomicity.                                                                                                                                                                                                                                                                             |
| Trailer handling       | A strict subset in TypeScript: the final paragraph, every line `Token: value`        | Git's full trailer rules                                      | The bindings expose no trailer parser. Carry writes only the strict form, so reading it back is exact.                                                                                                                                                                                                                                                                                         |
| Patch diffs for repair | jsdiff from both sides of each changed file                                          | `Diff.print`                                                  | es-git prints diffs without line origins (`+`, `-`, ` `), which makes them ambiguous.                                                                                                                                                                                                                                                                                                          |
| Action packaging       | Composite action: setup-bun, filtered frozen install, run source                     | A bundled `node24` action with committed `dist/`              | The CLI and Action run under Bun. Installing the Action and GitHub workspaces includes the generator without committing derived files.                                                                                                                                                                                                                                                         |
| Lint policy            | `@carry/oxlint-plugin` and the root policy vendored from gkze/universe at `a6443901` | Depending on a published package                              | None is published. The copy records its provenance and local changes in its README.                                                                                                                                                                                                                                                                                                            |
| Repair harness         | A `RepairAgent` port with Effect AI and Pi 1.5.2 (`pi-agent-core`, `pi-ai`) adapters | Pi's `pi-coding-agent` tools and compaction; Claude Agent SDK | Pi's loop runs one turn from a supplied transcript and stops on `finishTurn`, so it fits one turn per activity with no second journal. `pi-coding-agent` exposes only its whole package (TUI, MCP, native image code), its tools are not confined to the worktree, and its search tools download `rg` and `fd` at run time. The Claude Agent SDK keeps its own sessions and runs a subprocess. |
| Library declarations   | `skipLibCheck: true` in the root `tsconfig.json`                                     | Fully checked `.d.ts`                                         | effect 4.1.3 references `globalThis.Transferable`, which no lib can expose. Carry's sources stay fully checked.                                                                                                                                                                                                                                                                                |

## es-git binding

[`@gkze/carry-es-git`](../packages/es-git) applies a versioned patch series to
pinned upstream sources. The same native module owns repository handles,
objects, and operations. Patching the published JavaScript alone cannot recover
metadata discarded by the Rust binding.

- [Failures](../packages/git/src/failure.ts) carry libgit2 class and code as
  names and integers for both synchronous throws and rejected promises. Carry
  decodes these properties directly. HTTP status and unsupported URL protocol
  details still require the diagnostic within their respective error classes.
- [History](../packages/git/src/history.ts) reads parent counts and IDs from
  commit headers. Graph queries validate both commits before testing ancestry,
  including equality. Unrelated commits return false. Missing objects fail.
  Proposal lookup permits fetching an absent object and rejects wrong types.
- [Remotes](../packages/git/src/repository.ts) use configured names or native
  anonymous remotes for paths and URLs, avoiding config writes and cleanup.

- [References](../packages/git/src/refs.ts) use native direct updates and
  iteration over the common ref store, including linked checkouts. Only a
  structured missing ref is treated as absent.
- [Linked worktrees](../packages/git/src/linked.ts) check registration paths
  before reuse and removal. File operations and repair tools share
  [path confinement](../packages/git/src/confine.ts).

The remaining workarounds live in `@carry/git`:

- **Remote listing:** there is no `ls-remote`, so `fetchRef` clears its target
  ref, fetches, and treats a still-absent ref as a missing remote ref. Listing a
  prefix (backups, staging refs) fetches a refspec pattern into a scratch
  namespace instead.
- **In-memory merges:** a merge index cannot be written as a tree, so replay
  uses linked worktrees. A worktree is created on a branch Carry creates first
  (`refName` must be the full `refs/heads/…` name, or creation fails while HEAD
  is unborn), and removed with `prune`.
- **Signatures:** the bindings return times without time zone offsets, so
  replayed author dates keep their instant but are written in UTC.

## Not built yet

These are deliberate gaps, not omissions:

- **External coding agents.** The two in-process runtimes run one turn per
  activity. An external harness would need its own recovery contract.
- **Distributed execution.** Parallel settlement runs inside one process. Moving
  a run between runners would require transferring the recorded Git objects and
  journal together.
- **Automated live GitHub tests.** The repository's own test suite exercises the
  GitHub transaction against a fake GraphQL endpoint and a local staging remote.
  Live atomic promotions on github.com (pushing `refs/carry/staging/*` and
  moving refs via `updateRefs`) have succeeded in `gkze/opencode` (run
  `49011006558`) and `gkze/opencodex` (run `49011010029`), but no automated
  live-forge test suite runs in this repository.
- **Publishing products.** Versioning, packages, and releases stay in each
  fork's own workflows, downstream of `candidate`.
