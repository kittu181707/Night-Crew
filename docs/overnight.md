# Overnight readiness

**No unattended run is recorded here.** The [preflight](../runs/preflight.json) is a read-only inspection. It records a current fork commit, its green SonarQube Cloud analysis, a fresh Docker build and test totals, eligible findings, configured model names and the installed Tirion version. It grants no merge approval. The earlier [baseline](../runs/baseline.json) preserves the original sample and the timing failure observed then.

## Scope and freeze

The ordinary [owner policy](../nightcrew.yml) stays at Level 0. Only the explicit launcher uses the frozen [Level 2 policy](../policies/overnight/nightcrew.yml). The policy permits at most 20 PRs and 12 merges on the named fork. Only eligible dependency patches and minor updates are enabled. [Source trials](supervised.md) did not clear review. The 80-line and four-file limits, independent verification, and gate checks remain in force.

The window is **12:00–18:30 Asia/Kolkata** on December 22, 2026. For a separate retry on December 23 use the same times with that date. The launcher accepts dispatch from noon through **12:30:00 IST** inclusive. A 17:00 start would leave only 90 minutes in this window and is rejected. Start preflight early enough for it to finish by the cutoff. No run is scheduled automatically.

`min_minutes_between_items` defaults to zero and accepts integers from 0 through 1440. The frozen value is 20 minutes between starts, including time spent working. Each pacing sleep records `waiting` with reason `ITEM_PACING`. The journal retains the last start across interruption. Active work can retry without a new interval. A 390-minute window has at most 20 starts, including refusals. Available findings, approvals and service latency can reduce the actual total. Idle time is reported separately.

The launcher verifies the [policy digest](../policies/overnight/sha256.txt). The log records that digest and mutations check the original policy again. Policy files use LF endings.

Use a clean, trusted checkout of the reviewed commit. Follow the [setup](../README.md#try-a-read-only-review) first. In PowerShell 7, `./scripts/fresh.ps1` clones remote main into a new temporary directory, verifies HEAD, installs pinned dependencies, runs all checks and exercises the no-key dry run.

## Verify the release

In PowerShell 7, run `./scripts/qualify.ps1` from a clean checkout after CI and Cloud analysis complete. The script compares local HEAD with remote main, looks up the push workflow for that SHA and requests the quality gate by the exact main analysis ID. Pending results, revision mismatch and non-green results stop qualification. Check again after the final evidence commit. The Night Crew gate is independent of the fork's gate.

During verification the retry parser attracted a TypeScript S8786 finding even though the gate passed. The parser now trims leading spaces after matching the error prefix. A long-whitespace regression test exercises this path. The target JavaScript finding remains separate and unresolved.

## Check without launching

Use the ignored local `.env`. Set `FORK_OWNER`, `SONAR_TOKEN` and at least one configured model and key pair as described in [Running the crew](crew.md). The frozen policy owns the target project key. The launcher uses the configured Tirion profile. Set `TIRION_PATH` to override the executable or `TIRION_GROQ_MODEL` with `GROQ_API_KEY` to use a separate Groq profile. For GitHub, supply a fork-only fine-grained token or use an authenticated `gh` login with push permission. The CLI transport allows only the fork and operations needed by the adapters. Never give the worker a GitHub credential.

```sh
node --env-file=.env scripts/nightly.js check 2026-12-22T12:00:00+05:30
```

This checks fork ownership, write permission metadata, squash support, baseline gate, npm inventory, Sonar eligibility and isolated tests. It does not exercise a live merge or validate sustained model availability. Confirm the Night Crew project's own gate and CI on the exact release commit, protect the base against concurrent updates and keep the host on AC power with a stable connection. The GitHub merge endpoint pins the PR head and cannot atomically pin the base.

## Launch only when ready

The following command can write to the fork. It creates a detached PowerShell process on Windows. Run it once from the repository root shortly before the window. Do not run other writers against this fork. Allow time for the repeated preflight. The power request lasts only while the wrapper runs. Keep the machine logged in and the lid open.

```powershell
Start-Process -FilePath pwsh -WindowStyle Hidden -WorkingDirectory (Get-Location).Path -ArgumentList '-NoProfile','-File','scripts/overnight.ps1','-StartAt','2026-12-22T12:00:00+05:30' -RedirectStandardOutput 'nightly.stdout.tmp' -RedirectStandardError 'nightly.stderr.tmp'
```

Omega's daily schedule queues one explicitly selected night through its due-task API. The epoch maps to a stable run ID and the SQLite journal prevents duplicate work. A launch with fewer than six hours remaining is refused. There is no recurring OS task. The runner records genuine waiting periods, samples the live branch and updates the inventory every five minutes while idle. It stops starting new work at the deadline and completes in-flight safety checks. The report identifies the unstarted queue separately. An interrupted action or policy mismatch remains a failure. Do not manually restart or prompt a qualifying run.

## Evidence

The JSONL log, original receipts, `observe.jsonl` measurements, `unstarted.txt` and offline report live under `runs/`. Review actual timestamps, events, waits, failures and changes before claiming any duration. Keep the [process kill](reports.md) and [sandbox rollback](rollback.md) separate from unattended evidence. Historical public PRs came from a supervised Level 1 run. The [supervised Level 2 trial](supervised.md) stopped before publication.
