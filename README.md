# Night Crew

The dependency PR is green. Did the fix pass the original tests, or did the agent quietly remove one?

**Nothing merges without a receipt.**

Night Crew is an overnight maintenance crew for GitHub repositories. Each proposed change comes with a receipt you can open in the morning to see what changed, which tests ran and why the crew accepted or refused it.

**Under development.** The tools are connected and the [setup checks](docs/smoke-test.md) have run. The CLI and six-hour maintenance run are still ahead.

[Repository](https://github.com/kittu181707/Night-Crew) · [SonarQube Cloud dashboard](https://sonarcloud.io/summary/overall?id=kittu181707_Night-Crew) · [MIT license](LICENSE)

## How a change earns a receipt

Omega will coordinate six roles on a fork you control.

| Role | Responsibility |
| --- | --- |
| Scout | Find open SonarQube issues and outdated dependencies. |
| Triage | Check each finding against your policy and explain refusals. |
| Fixer | Ask Tirion to prepare the patch and record each attempt. |
| Verifier | Independently inspect the diff, run tests and check SonarQube. |
| Merger | Check the receipt before merging and monitor `main` afterward. |
| Reporter | Build an offline Morning Report from receipts and logs. |

Suppose a patch update passes CI but removes an assertion. The Verifier rejects the diff before it reaches the Merger. The receipt shows the missing assertion alongside the passing test output, so you can see why the PR stopped.

The first release targets fixes for SonarQube rules you explicitly allow and patch or minor dependency upgrades. Major upgrades are refused.

## Owner-controlled trust

| Level | Authority |
| --- | --- |
| 0 · Dry run | Give it a repository name and get a local report. The target stays untouched. |
| 1 · PR only | Open pull requests with receipts. You decide whether to merge. |
| 2 · Gated auto-merge | Merge only verified changes your policy allows. Revert if the gate on `main` turns red. |

## What can stop a merge?

- **Scope.** An example policy allows 12 PRs and 8 merges per night, with at most 80 changed lines across 4 files per change. A policy change stops the run.
- **Verification.** The writer cannot approve its own work. A clean checkout must build, pass the full test suite and clear SonarQube without new issues. Missing results block the merge.
- **Stale evidence.** Before merging, the crew saves a receipt that binds the diff, checks, verdict and Omega log entries to the exact commit and policy hash. If the branch or base changes, verification runs again.
- **Repeated failure.** After three distinct attempts, the crew records what needs your decision and moves on.

After a restart, Omega resumes from checkpoints and checks GitHub for existing work before retrying. The Morning Report leads with failures, refusals, reverts and recovery events. Each outcome links back to the original receipt.

## Setup and tools

Read [setup status](docs/setup-status.md), [smoke-test observations](docs/smoke-test.md), the [demo plan](docs/demo-script.md) and [contribution guide](CONTRIBUTING.md).

Tirion is the primary coding agent, connected via ChatGPT. Codex helped with planning, setup, editing and review. In setup tests, Omega recognized Gemini credentials and switched to a live Groq response during a simulated rate limit.
