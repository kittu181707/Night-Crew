# Contributing to Night Crew

Night Crew is under development. Read the [README](README.md), [setup status](docs/setup-status.md) and [smoke-test record](docs/smoke-test.md) for current progress and measured behavior.

## Module layout

The current baseline includes `src/state/run-log.ts` and `src/policy/` with temporary-directory tests under `test/`, TypeScript and ESLint configuration, and a bounded GitHub Actions check. The remaining module boundaries below are planned.

| Path | Responsibility |
| --- | --- |
| `src/crew/` | Scout, Triage, Fixer, Verifier, Merger and Reporter on Omega. |
| `src/policy/` | Schema, loading, policy hash and deterministic assertions. |
| `src/adapters/` | GitHub, SonarQube, Tirion worker and dependency-audit boundaries. |
| `src/state/` | Current append-only run log. Durable checkpoints and external-operation idempotency are planned. |
| `src/receipts/` | Per-item receipt data and offline HTML rendering. |
| `src/report/` | Morning Report built only from receipts and logs. |
| `src/cli/` | Future run, dry-run, report and resume entry points. |
| `test/` | Unit and integration tests, including independent verification and recovery. |
| `scripts/` | Build cleanup and future verification helpers. |
| `docs/` | Setup observations, architecture notes and the demo plan. |
| `runs/` | Future real timestamped logs, receipts and reports. No sample run evidence. |

## Local checks and CI

Use Node.js 22.18 or newer. Install the pinned development tools with `npm ci --ignore-scripts`. When changing dependencies, regenerate the lockfile with npm and review the diff.

Run `npm run check` before submitting changes. It runs `npm run typecheck`, `npm run lint` and `npm test`. `npm run build` cleans only the fixed project `dist/` path before compiling `src/` and `test/` with NodeNext resolution. Use `.js` in relative TypeScript imports. Tests use `node:test` and `node:assert/strict` on compiled files, with 90% line coverage and 85% branch coverage required for `dist/src/**/*.js`. Rebuilding prevents removed source tests from surviving in `dist/test/`.

GitHub Actions is configured to install with `npm ci --ignore-scripts` and run `npm run check` on every push and pull request on Node 22.18.0 and 24.x with read-only contents permission and bounded jobs. Consult [current CI results](https://github.com/kittu181707/Night-Crew/actions) and the separate [SonarQube dashboard and quality gate](https://sonarcloud.io/summary/overall?id=kittu181707_Night-Crew). SonarQube Cloud Automatic Analysis covers pushes and PRs to `main`. Keep that gate unchanged and do not add a duplicate scanner, secret-dependent job or `pull_request_target` workflow.

## Run-log boundary

See the [API example and trust limits](README.md#local-run-log-api). Pass only fixed enum values and neutral IDs. Keep LF endings for JSONL files. Use one writer per run in a trusted directory. Preserve rejected logs without editing them or exposing sensitive content.

Use temporary directories with cleanup in tests. Cover invalid inputs and adjacent valid cases without adding fixtures to `runs/` or weakening coverage gates. Keep enum additions deliberate and update runtime validation and tests together.

## Development conventions

- Keep changes small and tied to one maintenance or implementation concern. Describe actual commits in the past tense, such as `Added policy assertions`.
- Target TypeScript and Node.js 22.18 or newer. Do not document a command as working until its actual behavior is checked.
- Verify Omega APIs against cookbook examples 39, 41 and 52 and the published package source before writing agents. Use published `@future-agi` packages, never install packages from `@omega`.
- Test deterministic policy rejection, writer and verifier separation, capped retries, changed-policy aborts and duplicate-free recovery alongside the relevant implementation.
- Distinguish observed behavior, planned features and untested assumptions in documentation.

## Safety boundaries

The owner controls policy. Workers may read it but must never edit it. Fail closed on missing checks, changed policy, disallowed scope or uncertain external state. The writer must never approve its own work, and the Verifier must not rewrite the candidate or weaken its checks.

Use only the owner's repository or explicitly authorized fork as the maintenance target. Never push branches, open PRs or perform other writes upstream. Any later upstream contribution is a separate human decision. Scope unattended credentials to the target fork and do not inherit the developer account's broader access.

Keep blocked paths, diff limits, allowed rules and trust levels enforceable outside model judgment. Example owner policy caps a night at 12 PRs and 8 merges, and each change at 80 changed lines and 4 files. Do not add suppressions, remove tests or reduce assertions to make a change pass. Stop after three distinct repair attempts and record why human attention is needed. Never ask a human a question during the unattended window.

## Secrets and evidence

Prevent secret capture before logs are written. Pass only required credentials to each process. Filter sensitive fields at the logging boundary and exclude authorization headers, tokens, environment dumps and raw provider payloads from logs, receipts and model prompts. Keep local secrets out of source control.

If a credential leaks, stop collection, revoke or rotate it and quarantine affected artifacts. Do not publish the secret or silently rewrite a log and call it original evidence. Disclose the incident and any withheld artifact without repeating sensitive values.

Store a pre-merge verified receipt before permitting any merge. Bind it to the exact candidate head SHA and owner policy hash, with links to policy checks, fresh-clone build and tests, SonarQube PR analysis and the independent verdict. Re-verify if the candidate or base changes. Append merge, post-merge gate and revert outcomes without replacing the original verification.

Keep one append-only event log per real run, with ISO timestamps, role, item ID and stage. Preserve original results and failed attempts. Derive reports only from receipts and logs, and link each decision to its actual revision and checks. Do not invent counts, fill in missing outcomes or relabel scratch tests as product runs.

Keep the six-hour unattended run, pull-the-plug test and revert-on-red test separate and clearly labelled. Record the demo only after the genuine run. Follow the [demo evidence checklist](docs/demo-script.md#evidence-checklist-before-recording).
