# Hosted Workflow Verification

[Overview](../README.md) ·
[Dispatch recovery](architecture.md#hosted-workflow-recovery) ·
[Troubleshooting](troubleshooting.md#hosted-checks)

Use this path when a patch needs GitHub-hosted CI before it can ship. If a local
command covers the risk, use
[the simpler two-job workflow](../examples/github/carry.yml). These are
alternatives. Do not run both schedules against one published branch.

This example uses a **public fork and upstream**, a **private, independent
GitHub.com sandbox** for refresh and **manual promotion** from a trusted
checkout. It needs no fork token in the sandbox. It does not enable a model or
publish a release.

## 1. Select a check

From the fork's control checkout, run `carry workflows list` with the version of
Carry you plan to deploy. The command lists filenames on the configured upstream
branch. It does not check dispatch eligibility or enable any workflow.

For example, suppose a Markdown patch needs a web build. Choose a
verification-only workflow such as `web-check.yml`, not a release workflow that
signs or uploads packages. The file must exist on both the candidate and the
sandbox default branch. It must accept `workflow_dispatch` without required
inputs, check out the dispatched ref and run the intended build for that event.
Check job conditions: a green workflow that skips the build tests nothing.

Add the selection to the owning patch and the top level of the fork's
`.carry/config.json`. Here is a complete configuration shape. Replace both
example repositories, branch names and the check filename to match your fork.

```json
{
  "version": 1,
  "upstream": {
    "url": "https://github.com/UPSTREAM/PROJECT.git",
    "branch": "main"
  },
  "fork": { "remote": "origin", "branch": "carry/published" },
  "patches": [
    {
      "id": "markdown",
      "branch": "carry/patches/markdown",
      "workflows": { "verify": ["web-check.yml"] }
    }
  ],
  "workflows": { "verify": ["web-check.yml"] }
}
```

The patch check can supply failure details to a configured repair agent. Without
one, Carry tries the previous published revision. The stack check catches
interactions and can block publication, but does not start patch repair. Both
run before `strip`. If a workflow is push-only, use the underlying build command
in `verify` or maintain a dispatchable definition in the candidate. Discovery
does not convert triggers.

## 2. Run refresh in the sandbox

1. Create a private repository that is not a fork. Restrict access because it
   receives candidate history, logs and artifacts. Do not give it deployment
   credentials, publication secrets, privileged runners or access to sensitive
   organization secrets. Audit downstream triggers such as `workflow_run`.
2. Install the selected workflow definitions on its default branch. Keep them
   aligned with the candidate. If GitHub refuses a workflow-file change,
   reconcile the definitions through review rather than substituting a more
   privileged token.
3. Copy [hosted-refresh.yml](../examples/github/hosted-refresh.yml) to
   `.github/workflows/hosted-refresh.yml` in the sandbox. Set `OWNER/FORK`, the
   control branch and a reviewed Carry commit SHA. The workflow checks out the
   fork so `origin` points to the fork, while `github.repository` and
   `github.token` identify the sandbox.
4. Dispatch **Carry sandbox refresh** on the sandbox default branch. Check the
   refresh summary, selected child jobs and candidate SHA before accepting the
   handoff.

Carry checks the Actions bot identity, target visibility and repository names,
including the fork's push URL. Use only the sandbox's
[built-in token](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow).
It allows deliberate dispatch without starting ordinary push workflows on each
staging write. Never put the fork publication token in this job.

## 3. Inspect the handoff

In a trusted environment, use GitHub CLI with read access to the sandbox. Set
`SANDBOX` and `RUN_ID` to the sandbox name and the numeric **parent** run ID,
not the child build's ID.

```sh
gh run view "$RUN_ID" -R "$SANDBOX" \
  --json workflowName,headBranch,headSha,event,attempt,conclusion,url
```

Verify the expected workflow, reviewed default-branch commit, trigger and
successful conclusion. Set `ATTEMPT` to the attempt you inspected. The Action's
default Carry run ID is `<run-id>-<attempt>`. This example uploads the contents
of that one run directory.

```sh
handoff="$(mktemp -d)"
gh run download "$RUN_ID" -R "$SANDBOX" \
  -n "carry-$RUN_ID-$ATTEMPT" -D "$handoff"
jq '{run, candidate, settlements}' "$handoff/manifest.json"
```

Compare the run and candidate with the refresh summary. Review any held or
dropped patches. Keep the handoff outside the trusted checkout. It is untrusted
input, not executable code or a resumable journal.

## 4. Promote separately

Use a fresh trusted checkout of the fork's control branch with the same
configuration and a pinned Carry CLI matching the Action. Supply `CARRY_TOKEN`
from the trusted job's secret store only for promotion. The token must be able
to update the fork. Do not use the sandbox token or execute a binary from the
handoff.

```sh
carry promote --require-atomic \
  --manifest "$handoff/manifest.json" \
  --transfer "$handoff/transfer.git"
```

Promotion rechecks authoritative refs and reconstructs the candidate. It does
not independently certify the sandbox test results. If the upstream or fork
changed incompatibly, [start a fresh refresh](troubleshooting.md#promotion).
After promotion, release the confirmed candidate SHA from the fork's own trusted
release workflow, not the moving control branch.
