# Night Crew

The dependency PR is green. Did the fix pass the original tests, or did the agent quietly remove one?

**Nothing merges without a receipt.**

Night Crew is an overnight maintenance crew for GitHub repositories. Each proposed change comes with a receipt you can open in the morning to see what changed, which tests ran and why the crew accepted or refused it.

**Under development.** The event log, [policy layer](docs/policy.md) and [service adapters](docs/adapters.md) are implemented. The policy layer includes deterministic checks and adversarial unit tests. The [setup checks](docs/smoke-test.md) are complete. The [six Omega agents](docs/crew.md) choose actions from live evidence, record decisions and resume from local checkpoints. See the [read-only run](runs/omega-review/) for a model-selected queue with no package filter. The [two-item Level 1 trial](docs/level-one-trial.md) includes the interrupted first attempt and both verified fork PRs. The [offline Morning Report](docs/reports.md) is available. The [rollback test](docs/rollback.md) and [overnight preflight](docs/overnight.md) are available. The six-hour run is still pending.

**December 21 readiness update.** [Supervised trial evidence](docs/supervised.md) records three deferred source trials, a dependency trial that stopped before merge, two passing Omega route probes and a failed headless Tirion probe. The [preflight](runs/preflight.json) checks the fork. Check [host readiness](docs/overnight.md#windows-launch-checklist) separately before launch.

[Repository](https://github.com/kittu181707/Night-Crew) · [SonarQube Cloud dashboard](https://sonarcloud.io/summary/overall?id=kittu181707_Night-Crew) · [MIT license](LICENSE)

## Try a read-only review

Use Git, Node.js 22.18 or newer and Docker running Linux containers. Start in the cloned repository with Docker online. No tokens, model account or configuration file are required.

```sh
npm ci --ignore-scripts
npm run build
npm run dry-run -- kittu181707/night-crew-highlightjs
```

Open the printed `runs/<run-id>/index.html` locally. Substitute any public GitHub `owner/repo` with a root npm lockfile. Omit the name to use the demo fork from `.env.example`. The reviewer discovers the default branch, reads the npm manifests at the pinned commit and checks live version changes against a read-only policy. It never sends the repository a write request. Missing scans appear as warnings and the command exits with a nonzero status.

For recovery, run `npm run plug-test` after the same setup. The helper kills a separate process during verification, restarts the same job and checks that another restart changes no receipt or log. It needs at least one live finding. You can supply a repository with `npm run plug-test -- owner/repo`.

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

Tirion is the primary coding agent, connected via ChatGPT. Tirion implemented the log, policy layer, tests, build configuration and CI workflow. Tirion used Groq during a ChatGPT quota limit to draft the npm parser, Omega runner, journal, merger, report summary, model routing, agent decisions, project detection, test parsers and tests, and to propose the live dependency changes. Tirion also implemented the local preview, public Git reader, process-kill integration test, restricted GitHub CLI transport and overnight monitoring, and drafted the scheduler. Codex built the remaining adapters, wired the crew, corrected and tested the generated code and handled setup, documentation and verification. During setup, Omega recognized Gemini credentials and switched to a live Groq response during a simulated rate limit.
