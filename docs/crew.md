# Running the crew

Night Crew uses six Omega agents in a fixed order. Each agent sees one tool. A deterministic provider routes the tool call, so neither a model reply nor a prompt can grant approval. Tirion supplies the candidate edit. The other roles use local checks, Docker, GitHub and SonarQube Cloud. There is no Gemini call in this workflow.

## Prerequisites

Use Node 22.18 or later, Linux containers in Docker and the [Tirion CLI](smoke-test.md). Install with `npm ci --ignore-scripts` and build with `npm run build`. The current build and assertion counters target the selected Highlight.js fork. See [service boundaries](adapters.md) before changing repositories.

The checked-in [policy](../nightcrew.yml) stays at Level 0. For an owner-controlled Level 1 run, use a separate policy file, set trust_level to 1 and keep the repository, branch and Sonar project consistent. Give only the supervising process a fine-grained token limited to the fork. Write access is never needed for the upstream project.

## Bounded run from Node

Run this example as an ES module from the repository root after building. It reads the checked-in policy. Use a new run ID for a new run, or the same ID, directory, policy and options to resume.

```js
import { runMaintenance } from './dist/src/crew/index.js';

const results = await runMaintenance({
  runId: 'review-one',
  directory: 'runs',
  policyPath: 'nightcrew.yml',
  owner: 'kittu181707',
  githubToken: process.env.GITHUB_TOKEN,
  sonarToken: process.env.SONAR_TOKEN,
  dependencies: ['ansis', 'typescript'],
});
console.table(results.map(({ item, verdict, reason }) => ({ id: item.id, verdict, reason })));
```

Supply credentials through the supervisor environment if needed. To use an ignored local file, start Node with `--env-file=.env`. Tirion uses the current configured profile. Pass `tirionPath` for an absolute executable path, or `groqKey` to opt into the isolated Groq fallback. The optional dependency list filters live npm results. Omitting it includes all enabled sources. The example is a bounded API call. It does not schedule the six-hour run.

## Recovery and evidence

- Scout freezes the live queue and base. Triage checks eligibility, duplicate work and authority. A refused item never reaches a coding tool.
- Fixer gets up to three proposal attempts. The Verifier checks the proposed diff, then checks the published immutable commit against that proposal. It runs the baseline once per base and tests each head in a new volume. A branch can exist without a PR if the build fails. A PR can remain open with a failed verdict if Sonar rejects it.
- Reporter writes JSON in `runs/<runId>/`. The append-only `runs/<runId>.jsonl` records each role and stage. The first run event includes the policy hash. The [offline report](reports.md) and linked HTML receipts are generated at completion.
- Use a trusted local directory. Keep the private SQLite files under `runs/.nightcrew/` out of version control. They contain source proposals, an active run snapshot, usage counts and Omega checkpoints keyed by run, item, base and next stage. A separate SQLite write lock excludes concurrent workers sharing the directory. One run ID corresponds to one budget. Do not use different run IDs or directories to run multiple writers on the same fork.
- On a restart the workflow rechecks the branch, PR and expected commit before continuing a publication. If the base changes before the PR, it rediscovers candidates against the new base. An already-open PR with a stale base is left for review. The crew never force-pushes. Losing the journal requires manual reconciliation.
- Only Level 2 can merge. Merger rechecks the receipt, policy, head, parent, diff, usage and PR gate. After a squash it requires the verified tree and original parent, then waits up to the configured interval for a main analysis of that exact commit. A red result triggers a compensating commit. A timeout, unrelated head or ambiguous remote state requires review. A remote write with a lost response can be reconciled by restarting with the same run ID.
