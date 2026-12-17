# Troubleshooting Carry

[Overview](../README.md) · [Hosted setup](hosted-verification.md) ·
[Architecture](architecture.md)

Find the first failed phase, not the last skipped job. A successful refresh can
include held or dropped patches. A failed release may follow a successful
promotion.

| Symptom                                                        | Start here                                        |
| -------------------------------------------------------------- | ------------------------------------------------- |
| The patch did not ship as expected                             | [Patch and stack checks](#patch-and-stack-checks) |
| The workflow did not start, stopped, or never reported success | [Hosted checks](#hosted-checks)                   |
| Refresh was interrupted or the run ID is refused               | [Resume or restart](#resume-or-restart)           |
| The candidate exists but the published branch did not move     | [Promotion](#promotion)                           |
| Publication succeeded but a product build failed               | [Downstream release](#downstream-release)         |

## Find the evidence

Use the Action step summary or the CLI's manifest path to identify the run. The
default state directory is inside the checkout’s Git directory at `carry/`. If
you passed `--state` or the Action's `state`, use that directory instead.

| Path under the state directory    | What to inspect                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------- |
| `runs/<run>/progress.json`        | Settlements recorded after completed batches, if any.                           |
| `runs/<run>/repairs/<patch>.json` | Recorded repair attempts, when available. Treat prompts and output as private.  |
| `runs/<run>/manifest.json`        | Candidate SHA, captured upstream, stack and final settlements.                  |
| `runs/<run>/transfer.git`         | Bare repository for promotion in another checkout. Do not execute its contents. |
| `journals/<run>/journal.db`       | New runs' durable activity history. Preserve with the original checkout.        |
| `journals/<run>/workflows/`       | Hosted dispatch receipts. Preserve them during recovery.                        |

The [local-check example](../examples/github/carry.yml) uploads `runs/` even on
failure. The [sandbox example](../examples/github/hosted-refresh.yml) uploads
one successful run directory. Neither artifact is a snapshot of the original
checkout or journal.

## Patch and stack checks

- **Invalid patch or dependency.** Run `carry plan` and `carry patch check`.
  Check each configured branch, its own commit and `Patch-Id` trailer, then
  confirm the remote has the intended revisions. A valid local branch does not
  update the fork by itself.
- **Held or dropped.** Inspect the settlement reason. A held patch ships the
  previous revision. A dropped patch is absent. Inspect any proposal on
  `carry/review/<id>` after promotion. Do not assume the model's last edit
  shipped.
- **`PatchBlocked`.** A required patch cannot ship. Fix the patch, its
  dependency, or the check it failed. Do not mark a required change droppable to
  get a green run.
- **`StackConflict` or `StackRejected`.** Inspect the reported paths or command
  output. A patch passes on its dependencies, not necessarily with all siblings.
  Declare a missing dependency or fix the incompatible patches. Stack checks do
  not invoke the repair agent.
- **No repair attempt.** Confirm that repair is configured, the host supplied
  the model and its credentials, and the failure occurred during patch
  settlement. An unavailable check executable is an outage, not a code failure.
  The agent's `run_checks` tool runs local commands only. Hosted checks run when
  a revision is submitted.

## Hosted checks

1. **No child run.** Confirm the filename with `carry workflows list`. Check the
   sandbox's default branch and the candidate for that workflow,
   `workflow_dispatch`, required inputs and any branch conditions. Check the
   sandbox job's permissions and both fork URLs against the
   [setup requirements](hosted-verification.md#2-run-refresh-in-the-sandbox).
2. **Dispatch rejected.** Correct the reported permission or workflow problem.
   Start a new run after a definitive rejection. The same receipt will not
   submit it again.
3. **Dispatch uncertain.** Keep the original checkout and receipt. Inspect the
   sandbox Actions history for the recorded `carry/verify/` branch and workflow.
   Resume the same run if possible. Carry looks for one matching dispatch. Zero
   or multiple matches stop recovery. Reconcile any outstanding job before
   starting over. Do not delete the receipt to force a second POST.
4. **Child failed.** Check the run URL, failing step and exact commit. Carry
   passes bounded diagnostics from a failed job when available. Consult the
   complete job log for earlier errors. A cancellation, skipped workflow or
   hosted timeout is not a verified patch failure.
5. **Temporary ref remains.** Confirm the owning run and SHA, and rule out
   active or resumable work before manual cleanup. Never force-update a
   mismatched ref. A timeout in Carry does not prove the remote job stopped.

## Resume or restart

| Situation                                                                  | Safe next action                                                                                                                                                       |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RunInterrupted` from a transient outage, original checkout intact         | Fix the cause, then repeat `carry refresh --run <same-id>` in the same checkout with the same state path and configuration.                                            |
| Fresh runner or only the transfer artifact remains                         | Use a new run ID for refresh. A completed handoff can still be used for promotion.                                                                                     |
| Configuration changed, run pruned or a completed check needs a new verdict | Use a new ID. Passing local checks may still be cached by commit, command list and check policy.                                                                       |
| `StateConflict` or a missing marker in populated state                     | Preserve the directories and inspect their ownership. Do not fabricate a marker, edit SQLite or bypass the state lock. Restore a consistent backup or choose a new ID. |

The Action defaults to `<github.run_id>-<github.run_attempt>`. Rerunning a job
normally starts a new Carry run. Reusing the ID alone cannot move a journal
between checkouts.

## Promotion

- **`InvalidManifest`.** Check that manifest and transfer came from the same
  successful run and that the trusted control configuration matches. Do not edit
  the manifest to make it pass.
- **`ForkAdvanced` or stale lease.** Inspect the published and patch branch
  tips. If they changed outside this promotion, refresh against current refs
  rather than forcing a push.
- **`PromotionRejected` or `ForgeError`.** Check the target remote, authority to
  update refs, branch protection and service status. Keep the atomic requirement
  enabled. After an ambiguous write, inspect remote refs before retrying the
  identical handoff. Direct transactions can partially apply. Preserve backup
  and transition refs for recovery.
- **`AlreadyPromoted`.** The intended refs are already in place. This is a
  successful no-op, not proof that a release was published.

## Downstream release

If refresh and promotion passed, check which SHA the release used. For example,
a web bundle can exceed its size limit even though all patch unit tests passed.
Add a nonpublishing build or budget check at stack scope. If one patch owns the
regression, also check it at patch scope so repair can see the failure. Keep
signing, uploading and deployment in the fork's release workflow.
