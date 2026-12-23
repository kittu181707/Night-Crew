# Night Crew

The dependency PR is green. Did the fix pass the original tests, or did the agent quietly remove one?

**Nothing merges without a receipt.**

Night Crew is an overnight maintenance crew for GitHub repositories. Each proposed change comes with a receipt you can open in the morning to see what changed, which tests ran and why the crew accepted or refused it.

The [live preflight](runs/preflight-dev-minimums.json) found eight eligible development tools and no safe package upgrades. The [owner policy](docs/overnight.md#development-minimums) allows up to three PRs to raise declared minimums to versions already in the lockfile. Installed versions stay unchanged. Each PR still needs independent verification before it can merge.

## Evidence you can inspect

| Question | Evidence |
| --- | --- |
| Did SonarQube find anything during development? | Cloud marked [S2310](https://sonarcloud.io/project/issues?id=kittu181707_Night-Crew&open=AaKgYoZO6KT2bImpX6bC) and [S2871](https://sonarcloud.io/project/issues?id=kittu181707_Night-Crew&open=AaKgYoZO6KT2bImpX6bD) fixed after [this change and regression test](https://github.com/kittu181707/Night-Crew/commit/4351f64d0693943f0d3f792752326577abac6d56). Both findings were in Night Crew's dependency analysis code. |
| Can it finish a new change? | Scout chose from seven candidates. Tirion wrote the edit. After a forced restart the crew opened and merged [PR #3](https://github.com/kittu181707/night-crew-highlightjs/pull/3). Both builds ran 1,844 tests with three skipped and zero failures. [Inspect the receipt](runs/trial-publish-drill/dep-4b2d2d6623f24820-607918db9df9e0af30881e381413509ea200e6c9.json). |
| When does it say no? | [Seven autonomous refusals](runs/trial-merge-dec23/index.html) show the limits on diff size and changes to other dependency requirements. |
| Can a green PR still need review? | [PR #4](https://github.com/kittu181707/night-crew-highlightjs/pull/4) changed one exported binding. SonarQube reported zero new issues but did not return the original finding as fixed. The [crew left it open](docs/supervised.md#review-only-sonar-fix). A separate [local SonarQube replay](runs/replay-4f91d35a-0e0d-48e8-a4bb-0d86638116c1.json) tracked the same local S6861 issue from OPEN to FIXED on the two PR revisions. [Reproduction steps](docs/supervised.md#repeat-the-local-issue-check). |
| What survives a restart? | [The supervisor killed the worker](runs/trial-publish-drill/drill.jsonl) after GitHub accepted the branch and before a PR existed. [The trace](runs/trial-publish-drill/trace.jsonl) records exactly one publication, one PR, one squash and a green gate on the resulting commit. |
| Did it run unattended? | The six-hour run is pending. The [launch checklist](docs/overnight.md) separates host readiness, repository checks and the scheduled window. |

The [six Omega agents](docs/crew.md) choose actions using live evidence. [Policy checks](docs/policy.md) constrain every write. The [Morning Report](docs/reports.md) opens offline and links decisions to the underlying receipts.

[Repository](https://github.com/kittu181707/Night-Crew) · [SonarQube Cloud dashboard](https://sonarcloud.io/summary/overall?id=kittu181707_Night-Crew) · [MIT license](LICENSE)

## Try a read-only review

Use Git, Node.js 22.18 or newer and Docker running Linux containers. Start in the cloned repository with Docker online. No tokens, model account or configuration file are required.

```sh
npm ci --ignore-scripts
npm run build
npm run dry-run -- kittu181707/night-crew-highlightjs
```

Open the printed `runs/<run-id>/index.html` locally. Substitute any public GitHub `owner/repo` with a root npm lockfile. Omit the name to use the demo fork from `.env.example`. The reviewer discovers the default branch, reads the npm manifests at the pinned commit and checks live version changes against a read-only policy. It never sends the repository a write request. Missing scans appear as warnings and the command exits with a nonzero status.

### Pull the plug

After setup, run the following command with Docker running.

```sh
npm run plug-test
```

This read-only drill kills a separate process during verification, restarts the same job and checks that another restart changes no receipt or log. It needs at least one live finding. You can supply a repository with `npm run plug-test -- owner/repo`. The [rollback drill](docs/rollback.md) uses an isolated repository. Reverting a red gate on the public fork remains unproven.

This local preview uses deterministic checks. To exercise the [six model-backed Omega roles](docs/crew.md), use `runMaintenance`. The preview can also list Sonar findings if `SONAR_REPO` matches the requested repo and `SONAR_PROJECT_KEY` and `SONAR_TOKEN` are set in the environment or a local `.env`. The preview authorizes no Sonar fixes.

## How a change earns a receipt

Omega coordinates six roles on a fork you control.

| Role | Responsibility |
| --- | --- |
| Scout | Prioritize live SonarQube findings and outdated dependencies. |
| Triage | Check each finding against your policy and explain refusals. |
| Fixer | Ask Tirion to prepare the patch and record each attempt. |
| Verifier | Independently inspect the diff, run tests and check SonarQube. |
| Merger | Check the receipt before merging and monitor `main` afterward. |
| Reporter | Select the emphasis for each receipt in the offline Morning Report. |

Suppose a patch update passes CI but removes an assertion. The Verifier rejects the diff before it reaches the Merger. The receipt shows the missing assertion alongside the passing test output, so you can see why the PR stopped.

The first release targets fixes for SonarQube rules you explicitly allow and patch or minor dependency upgrades. Major upgrades are refused.

## Owner-controlled trust

| Level | Authority |
| --- | --- |
| 0 · Dry run | Review eligible findings locally. The target stays untouched. |
| 1 · PR only | Open pull requests with receipts. You decide whether to merge. |
| 2 · Gated auto-merge | Merge only verified changes your policy allows. Revert if the gate on `main` turns red. |

## What can stop a merge?

- **Scope.** The overnight policy allows up to 20 PRs and 12 merges per night, with at most 80 changed lines across 4 files per change. A policy change stops the run.
- **Verification.** The writer cannot approve its own work. A clean checkout must build, pass the full test suite and clear SonarQube without new issues. Missing results block the merge.
- **Stale evidence.** Before merging, the crew saves a receipt that binds the diff summary, checks and verdict to the exact commit and policy hash. A changed head or base invalidates that approval.
- **Repeated failure.** After three failed proposal attempts, the crew records what needs your decision and moves on.

After a restart, Omega resumes from checkpoints and checks GitHub for existing work before retrying. See [running the crew](docs/crew.md) for the Node API, recovery steps and current limitations.

## Development baseline

Use Node.js 22.18 or newer. The checks need no credentials or environment file.

```sh
npm ci --ignore-scripts
npm run check
```

| Command | Purpose |
| --- | --- |
| `npm run build` | Remove only the project `dist/` directory and compile source and tests. |
| `npm run typecheck` | Strict TypeScript checking without output. |
| `npm run lint` | Recommended JavaScript and TypeScript ESLint rules. |
| `npm test` | Rebuild, then run compiled Node tests with source coverage gates of 90% lines and 85% branches. |
| `npm run check` | Typecheck, lint and run the coverage-gated tests. |

[GitHub Actions](https://github.com/kittu181707/Night-Crew/actions) runs these checks on every push and pull request using Node 22.18.0 and 24.x. Each job has read-only access and a ten-minute limit. [SonarQube Cloud](https://sonarcloud.io/summary/overall?id=kittu181707_Night-Crew) automatically analyzes pushes and pull requests to `main` separately. CI enforces the coverage thresholds independently.

## Local run-log API

After building, try this example from the project root in a Node.js ES module. It writes to a temporary directory so test data stays out of `runs/`.

```js
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRunLog } from './dist/src/state/run-log.js';

const directory = mkdtempSync(join(tmpdir(), 'night-crew-example-'));
const log = openRunLog(directory, 'night-001');
try {
  console.log(log.append({ agent: 'system', itemId: null, stage: 'run', event: 'started' }));
} finally {
  log.close();
}
```

Each call appends one UTF-8 JSON line with a UTC timestamp and run ID to `<runId>.jsonl`. Reopening validates the existing bytes. Both the writer and `parseRunLog` reject mixed run IDs, malformed records and incomplete lines.

- Use a fixed agent, stage, event and optional reason from [the source](src/state/run-log.ts). Attempts range from 1 to 3. Use `null` for a run-level item. Free text and extra fields are rejected.
- Use neutral IDs of up to 48 ASCII letters, digits or hyphens, starting with a letter. Only item IDs allow dots between digits, as in `dep-lodash-4.17.20-to-4.17.21`. Never pass secrets. Pattern checks catch only some credential formats.

- Use one writer per run in a trusted directory with trusted ancestors. The writer refuses symlinks and files with multiple hard links. It cannot prevent another process from replacing paths or changing the file.
- The writer syncs each line before returning. A write or sync failure disables that writer. Preserve the file for diagnosis. The log alone cannot restore a workflow or guarantee recovery from power loss.

## Setup and tools

Read [setup status](docs/setup-status.md), [target selection and Level 0 owner policy](docs/target-selection.md), [smoke-test observations](docs/smoke-test.md), the [demo plan](docs/demo-script.md) and [contribution guide](CONTRIBUTING.md).

## How we built Night Crew

Tirion was our main coding tool. Its ChatGPT-backed sessions wrote the policy checks, run log, recovery tests, GitHub transport and other components. When we hit provider limits, we also used Tirion with Groq for drafts. Codex handled setup and verification, implemented additional adapters and integration logic, revised generated code and prepared documentation. We tried Ollama for the audit parser without a confirmed edit. The team also reviewed feedback from Claude about attribution and launch timing.

The [Tirion build history](docs/built-with-tirion.md) covers 48 recorded sessions through the supervised Level 2 release. Two were setup probes. Of the other 46, 22 recorded successful file writes, 18 returned text drafts and six had no confirmed output. Three later sessions wrote the [morning handover and tests](https://github.com/kittu181707/Night-Crew/commit/0a3ba819b268c73b6bdf6b7a738b57648ee126d4), bringing the count at that checkpoint to 51. The index documents 21 more sessions for the live recovery drill and follow-up work. The index links to matching code in Git and explains why those counts cannot establish a percentage of authorship.

At runtime, six Omega agents use Gemini with Groq fallback for decisions. The Fixer delegates edits to Tirion. Docker runs the independent checks and SonarQube Cloud supplies the quality gates.

### Other tools used

- Codex coordinated setup, wrote some earlier adapters and integration code, reviewed changes, ran tests and prepared documentation.
- Claude contributed planning and review feedback on safety, evidence and timing.
- ChatGPT supplied the model behind Tirion's OAuth profile. Gemini and Groq served Omega decisions. Groq also supported a separate Tirion fallback.
- We tried Ollama during development and abandoned that route without a confirmed code edit.
- Docker isolated dependency refreshes and tests. GitHub hosted the fork, PRs and CI.

Our [tool feedback](docs/feedback-draft.md) links the observed provider failures to their traces.
