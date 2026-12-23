# Overnight readiness

**Completed December 23.** [Results and evidence](shift.md) cover the unattended shift. This page preserves the original launch instructions. The window has closed. The [preflight](../runs/preflight.json) is a read-only inspection. It records an earlier fork commit, its green SonarQube Cloud analysis, a fresh Docker build and test totals, eligible findings, configured model names and the installed Tirion version. It grants no merge approval. The earlier [baseline](../runs/baseline.json) preserves the original sample and the timing failure observed then.

## Scope and freeze

### Development minimums

When a team tests a newer version of a build tool than its manifest requires, another install can still resolve an older version. The owner opted in to raising a development tool's minimum to the exact version already in the lockfile. This narrows the declared range. It leaves the installed version, package contents and all other requirements unchanged.

The crew discovers candidates from the current manifest and lockfile. It skips competing upgrades and existing work. Scout chooses from the live queue. Tirion edits one declaration and the worker synchronizes the root lockfile entry. Verifier checks both edits against the original files, including every unchanged byte outside those two values. Tests, the exact PR gate, the merger decision and post-merge checks still apply.

The owner approved **at most three** of these changes in this run. A persisted reservation counts against that limit even after an ambiguous write. These changes also count against the overall limits. Reports distinguish a minimum change from a package upgrade. The default policy leaves the feature disabled.

The [post-drill check](../runs/preflight-after-drill.json) found nine outdated dependencies and seven that passed initial triage. Six failed the refreshed diff checks and one already had an open PR. **Zero fresh dependency previews passed** at 09:50 IST. The baseline passed on its single retry. The crew can monitor, refuse work and discover new releases, but another merge depends on the live inventory.

The ordinary [owner policy](../nightcrew.yml) stays at Level 0. Only the explicit launcher uses the frozen [Level 2 policy](../policies/overnight/nightcrew.yml). The policy permits at most 20 PRs and 12 merges on the named fork. The crew can propose direct patch and minor upgrades and separately align development minimums. [Source trials](supervised.md) did not clear review. Following the [live recovery drill](supervised.md#december-23-live-recovery-drill), the owner policy allows 80 manifest lines and 160 lockfile lines separately. An existing direct package requirement can change only if the same locked installation satisfies both ranges. Changes to other packages, new requirements, unrelated metadata and major upgrades remain blocked.

The December 23 window was **15:00–21:30 IST**. The launcher must finish preflight and dispatch between **15:00 and 15:30** to leave at least six hours. Start the wrapper early with the 15:00 timestamp below. It waits until the window opens. The earlier noon window elapsed without a run.

`min_minutes_between_items` defaults to zero and accepts integers from 0 through 1440. The frozen value is 20 minutes between starts, including time spent working. Each pacing sleep records `waiting` with reason `ITEM_PACING`. The journal retains the last start across interruption. Active work can retry without a new interval. A 390-minute window has at most 20 starts, including refusals. Available findings, approvals and service latency can reduce the actual total. Idle time is reported separately.

The launcher verifies the [policy digest](../policies/overnight/sha256.txt). The log records that digest and mutations check the original policy again. Policy files use LF endings.

Use a clean, trusted checkout of the reviewed commit. Follow the [setup](../README.md#try-a-read-only-review) first. In PowerShell 7, `./scripts/fresh.ps1` clones remote main into a new temporary directory, verifies HEAD, installs pinned dependencies, runs all checks and exercises the no-key dry run.

## Verify the release

In PowerShell 7, run `./scripts/qualify.ps1` from a clean checkout after CI and Cloud analysis complete. The script compares local HEAD with remote main, looks up the push workflow for that SHA and requests the quality gate by the exact main analysis ID. Pending results, revision mismatch and non-green results stop qualification. Check again after the final evidence commit. The Night Crew gate is independent of the fork's gate.

During verification the retry parser attracted a TypeScript S8786 finding even though the gate passed. The parser now trims leading spaces after matching the error prefix. A long-whitespace regression test exercises this path. The target JavaScript finding remains separate and unresolved.

## Windows launch checklist

Run these checks on the actual launch machine. A successful repository check alone cannot establish host readiness. Keep any supervised probe separate from the scheduled run.

1. Plug in the charger, verify AC in Windows, keep the lid open and leave the user session signed in. Set plugged-in sleep to Never for the window. Confirm `sleepSecondsAC` is zero. The wrapper requests wakefulness while running. It cannot prevent a lid close, power loss or forced restart.
2. Review Windows Update in Settings for pending restarts and make sure active hours or a pause cover the full window. Registry values are advisory and cannot guarantee that a managed device will stay up.
3. Build first. Within one hour of launch run `node --env-file=.env scripts/headless.js trial-host-$(Get-Date -Format yyyyMMddHHmmss)` in PowerShell. It sends one random challenge through the local Tirion profile with tools disabled. Require exit zero and a valid response. Record its unique ID as a supervised trial, not qualifying unattended evidence. The Windows snapshot checks the latest probe matching the configured route and model, preserving its UTC timestamp. Repeat after any credential or profile change. A version check cannot verify a signed-in worker.
4. Run `./scripts/windows-readiness.ps1`. Require AC, no scheduled restart, sleep disabled, Docker engine reachable and a recent successful probe. Investigate missing values manually. Check free drive space and Docker Desktop's storage for the image, multiple fresh clones and logs. Disk consumption can change during a run.
5. Run a fresh `scripts/nightly.js check` using the chosen date below and read the actual result. Verify GitHub and Sonar status, sole write access during the window, reliable network and sufficient provider capacity. A preflight cannot guarantee future quota, connectivity, session validity or absence of concurrent pushes.

The [December 21 probe](../runs/trial-host-tirion/result.json) failed. The [host snapshot](../runs/trial-host-tirion/windows.json) showed battery operation and three-minute sleep timers. Resolve those conditions and obtain fresh worker evidence before starting.

## Check without launching

Use the ignored local `.env`. Set `FORK_OWNER`, `SONAR_TOKEN` and at least one configured model and key pair as described in [Running the crew](crew.md). The frozen policy owns the target project key. The launcher, supervised driver and headless check share [worker configuration](../scripts/worker.js). Set `TIRION_ROUTE=local-then-groq` with `TIRION_GROQ_MODEL` and `GROQ_API_KEY` for an isolated secondary route. The selected declaration or source can be sent to Groq if the local profile reports a rate limit or network failure. Each proposal permits at most two worker invocations, including one retry after a one-second network delay. Authentication, cancellation and unsafe output stop that item. A bare exit 75 permits one same-route retry. See [live worker checks](supervised.md#december-22-worker-checks). Set `TIRION_PATH` to override the executable or `TIRION_GROQ_MODEL` with `GROQ_API_KEY` to use a separate Groq profile. For GitHub, supply a fork-only fine-grained token or use an authenticated `gh` login with push permission. The CLI transport allows only the fork and operations needed by the adapters. Never give the worker a GitHub credential.

```sh
node --env-file=.env scripts/nightly.js check 2026-12-23T15:00:00+05:30
```

This checks fork ownership, write permission metadata, squash support, baseline gate, npm inventory, Sonar eligibility and isolated tests. It does not exercise a live merge or validate sustained model availability. Confirm the Night Crew project's own gate and CI on the exact release commit, protect the base against concurrent updates and keep the host on AC power with a stable connection. The GitHub merge endpoint pins the PR head and cannot atomically pin the base.

## Launch only when ready

Launch runs a fresh Tirion challenge and refuses dispatch if the primary route did not answer successfully within the last hour. A fallback answer cannot satisfy the probe. The separate check command is informational. To require the ChatGPT OAuth profile for every attempt, set `TIRION_ROUTE=local` and `TIRION_EXPECTED_PROFILE=chatgpt`. This pins the worker to the primary profile, checks its authentication and retries a confirmed rate limit once after a short delay. Authentication checks cannot measure the remaining ChatGPT allowance.

Read the preflight's dependency counts separately. Triage accepts version ranges. A viable preview also excludes duplicate work, refreshes the lockfile in Docker and checks the resulting diff. It still needs a real Tirion proposal, tests and gates. Unknown and failed previews carry no approval. The preview budget is six minutes. The live run records provider responses in `provider-usage.jsonl` with numeric rate-limit headers when supplied. Missing values stay unknown.

Morning delivery is optional. Set `NIGHTCREW_NOTIFY=1` and provide an official Slack or Discord incoming webhook in `NIGHTCREW_WEBHOOK_URL` to send aggregate counts after completion. The launcher records the delivery attempt before sending. It won't automatically retry an ambiguous response. The local HTML report works without a webhook. To request a separate manual delivery, run `node --env-file=.env scripts/report.js <run-id> --notify`.

The following command can write to the fork. It creates a detached PowerShell process on Windows. Run it once from the repository root shortly before the window. Do not run other writers against this fork. Allow time for the repeated preflight. The power request lasts only while the wrapper runs. Keep the machine logged in and the lid open.

```powershell
Start-Process -FilePath pwsh -WindowStyle Hidden -WorkingDirectory (Get-Location).Path -ArgumentList '-NoProfile','-File','scripts/overnight.ps1','-StartAt','2026-12-23T15:00:00+05:30' -RedirectStandardOutput 'nightly.stdout.tmp' -RedirectStandardError 'nightly.stderr.tmp'
```

Omega's daily schedule queues one explicitly selected night through its due-task API. The epoch maps to a stable run ID and the SQLite journal prevents duplicate work. A launch with fewer than six hours remaining is refused. There is no recurring OS task. The runner records genuine waiting periods, samples the live branch and updates the inventory every five minutes while idle. It stops starting new work at the deadline and completes in-flight safety checks. The report identifies the unstarted queue separately. An interrupted action or policy mismatch remains a failure. Do not manually restart or prompt a qualifying run.

## Evidence

The JSONL log, original receipts, `observe.jsonl` measurements, `unstarted.txt` and offline report live under `runs/`. Review actual timestamps, events, waits, failures and changes before claiming any duration. Keep the [process kill](reports.md) and [sandbox rollback](rollback.md) separate from unattended evidence. Historical public PRs came from a supervised Level 1 run. The [supervised recovery trial](supervised.md#recovery-after-a-policy-refusal) continued after four refusals and stopped before publication. The [December 23 review](supervised.md#december-23-level-2-review) reverified and merged one existing PR with a green post-merge gate. It was a supervised trial, not qualifying unattended evidence. The overnight policy does not adopt open PRs. The remaining queue may consist entirely of refusals and read-only observations.
