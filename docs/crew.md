# Running the crew

Omega runs six roles in a fixed order. Each role has a separate instruction, evidence and one scoped tool. When several actions are possible, the configured model chooses one. Omega validates the exact answer before invoking the tool. A refusal, unsupported answer or provider outage can never authorize a write. A malformed decision stops the run at a recoverable checkpoint.

| Role | What the model decides | What the supervisor enforces |
| --- | --- | --- |
| Scout | Prioritize a finding from live npm and Sonar results. | Only IDs from the current shortlist are accepted. |
| Triage | Proceed or defer. | The owner policy has final say on eligibility and authority. |
| Fixer | Select a proposal strategy or defer. | Only Tirion supplies source edits. Every retry uses a different strategy. |
| Verifier | Review bounded excerpts of changes and proceed or defer. | Independently check the full diff, test counts and PR gate. |
| Merger | Hold or request a merge at Level 2. | Recheck the PR, usage, policy and measurements. Reconcile interrupted operations. |
| Reporter | Lead with risk, validation or an overview. | Render facts from saved evidence. The model cannot supply numbers or verdicts. |

The receipt identifies each action as `model` or `constraint`. A single remaining option, such as one candidate or recovery of a recorded choice, requires no inference. Disabled stages appear as `skipped` in the new logs. A Level 0 run can exercise Scout, Triage and Reporter.

## Prerequisites

Use Node 22.18 or later, Linux containers in Docker and, for edit proposals, the Tirion CLI. Install with `npm ci --ignore-scripts` and build with `npm run build`. See [service boundaries](adapters.md) before changing repositories.

The checked-in [policy](../nightcrew.yml) stays at Level 0. For an owner-controlled Level 1 run, use a separate policy file, set trust_level to 1 and keep the repository, branch and Sonar project consistent. Give only the supervising process a fine-grained token limited to the fork. Write access is never needed for the upstream project.

## Preview and recovery

`npm run dry-run -- owner/repo review-one` uses a separate local Level 0 engine with no model credentials. A complete invocation with the same arguments rebuilds the report from saved results. An interrupted invocation resumes the pending verifier using the saved queue. Give each new review its own ID. Use a trusted directory and keep the local SQLite files. The preview samples the branch again at verification and at completion. Unsupported inputs and service outages are shown separately from findings.

## Bounded run from Node

Run this example as an ES module from the repository root after building. It reads the checked-in policy. Use a new run ID for a new run, or the same ID, directory, policy and options to resume.

```js
import { runMaintenance } from './dist/src/crew/index.js';

const models = ['gemini', 'groq'].flatMap(provider => {
  const prefix = provider.toUpperCase();
  const model = process.env[prefix + '_MODEL'];
  const apiKey = process.env[prefix + '_API_KEY'];
  return model && apiKey ? [{ provider, model, apiKey }] : [];
});
const results = await runMaintenance({
  runId: 'review-one',
  directory: 'runs',
  policyPath: 'nightcrew.yml',
  owner: process.env.FORK_OWNER,
  sonarToken: process.env.SONAR_TOKEN,
  models,
  maxItems: 1,
});
console.table(results.map(({ item, verdict, reason }) => ({ id: item.id, verdict, reason })));
```

Set `FORK_OWNER` to the fork owner's login and supply at least one matching model name and API key from [.env.example](../.env.example). Run with `node --env-file=.env` and your module path. The example offers Gemini first and Groq as fallback when both are configured. It passes no GitHub write credential. For write runs supply `githubToken` explicitly. Model calls consume provider quota and may incur charges. The selected providers can receive finding metadata, bounded changed lines and check summaries. Use only repositories appropriate for those services.

`maxItems` caps processed items without naming packages. Omitting it processes the queue. `scoutWindow` defaults to 12 and draws from both sources when the queue exceeds that size. `gateTimeoutMs` defaults to five minutes for the PR. The owner policy sets the post-merge wait. See [project options](adapters.md) for build and test settings. Tirion uses its configured profile. `tirionPath` selects an executable. For an isolated Groq worker, pass both `groqKey` and `tirionModel`.

## Recovery and evidence

- Scout freezes the live queue and base. Triage checks eligibility, duplicate work and authority. A refused item never reaches a coding tool.
- Fixer gets up to three proposal attempts. The Verifier checks the proposed diff, then checks the published immutable commit against that proposal. It runs the baseline once per base and tests each head in a new volume. A branch can exist without a PR if the build fails. A PR can remain open with a failed verdict if Sonar rejects it.
- Reporter writes JSON in `runs/<runId>/`. The append-only `runs/<runId>.jsonl` records each role and stage. The first run event includes the policy hash. The offline report and linked HTML receipts are generated at completion.
- Use a trusted local directory. Keep the private SQLite files under `runs/.nightcrew/` out of version control. They contain source proposals, an active run snapshot, usage counts and Omega checkpoints keyed by run, item, base and next stage. A separate SQLite write lock excludes concurrent workers sharing the directory. One run ID corresponds to one budget. Do not use different run IDs or directories to run multiple writers on the same fork.
- On a restart the workflow rechecks the branch, PR and expected commit before continuing a publication. If the base changes before the PR, it rediscovers candidates against the new base. An already-open PR with a stale base is left for review. The crew never force-pushes. Losing the journal requires manual reconciliation.
- Only Level 2 can merge. Merger rechecks the receipt, policy, head, parent, diff, usage and PR gate. After a squash it requires the verified tree and original parent, then waits up to the configured interval for a main analysis of that exact commit. A red result triggers a compensating commit if the branch still points at that squash. An unavailable or nonzero new-issue count on a green gate requires human review. A timeout, unrelated head or ambiguous remote state requires review. A remote write with a lost response can be reconciled by restarting with the same run ID.

## Scheduled runs

The [December 23 policy](../policies/overnight/nightcrew.yml) records the owner-approved Level 2 run. Its time window has closed. Keep the policy and its digest intact if you want to check the archived evidence.

For another run, use a separate checkout. Configure your own fork, branch, SonarQube project, schedule and limits in the overnight policy. Review the permissions and record the SHA-256 digest of the exact policy bytes in the adjacent `sha256.txt`. Use the matching start time with seconds and a numeric UTC offset. Allow more than six hours for the window and start preflight early.

```sh
node --env-file=.env scripts/nightly.js check <start-time>
```

The check reads the target and runs the baseline and diff previews. The launch command can publish and merge changes. On Windows, run `./scripts/overnight.ps1 -StartAt <start-time>` from PowerShell 7 on AC power. The launcher checks Tirion again and waits for the window. Keep one writer per fork.
