# Morning Report

Open a local copy of an index file in your browser. GitHub's file viewer displays the HTML source. Keep the adjacent receipts and the parent JSONL file and nightcrew.css together. No server, credentials, network or JavaScript are needed to read them. GitHub diff and check links require a connection.

| Run | Open after cloning | What the evidence covers |
| --- | --- | --- |
| Process kill test | [plug-74e13a6c54e76826](../runs/plug-74e13a6c54e76826/index.html) | The local Level 0 verifier was terminated mid-item. The restart reused the queue and completed nine dependency reviews. A second restart left the log and receipts unchanged. No model or publication was involved. |
| Omega selection | [omega-review](../runs/omega-review/index.html) | Live Level 0 review through Groq. The supervisor limited the item count and supplied no package names. See each receipt for model choices and the log for skipped stages. |
| Two fork PRs | [level-one-b](../runs/level-one-b/index.html) | Review both upgrades, see the exact tested revisions and compare before and after test counts. |
| Interrupted trial | [level-one](../runs/level-one/index.html) | A restart, three failed attempts on one item and an unfinished second item. The log does not establish the exact interruption time. |
| Read-only inventory | [inventory-check](../runs/inventory-check/index.html) | December 21 mini-run on the same fork, filtered to ansis and TypeScript. The two repository measurements both found 202 unresolved SonarQube issues and 11 direct npm outdated entries. No write was requested. |

## Rebuild from the local record

After installing dependencies with `npm ci --ignore-scripts`, run `npm run build` and then `npm run report -- level-one-b`. Substitute another run ID to rebuild its report. The report command reads existing evidence and writes only HTML and a shared local stylesheet. The programmatic crew also renders at run completion.

- The report reads the run log, item receipts and optional run measurement receipt. A missing measurement stays unavailable. No totals are inferred from PR gates. The earlier trials predate repository snapshots.
- The public runner samples unresolved project issues and all direct entries in npm outdated before and after processing. The npm count includes packages whose latest release is outside the installed version range. The scout separately considers changes to the version wanted by the manifest. Counts may change independently of the crew.
- Receipt log numbers refer to the original JSONL file. A restart shows adjacent events. A missing completion event leaves the duration unknown. Older records lack some of the current receipt fields.
- These are short integration runs. None qualifies as six hours of unattended activity.

## Proposed dependency impact and branch observations

A refreshed proposal records the declared range, locked version and line count against the policy cap. Other lockfile entries exclude the root and direct target. Requirement changes are counted by section and name, with up to five safe example names. These figures describe proposed file changes. A refusal can have impact data even though nothing reached GitHub.

During scheduled waits, the crew samples the current branch. The report reads observe.jsonl, counts partial samples, and links to the raw observations. SonarQube gate and new-issue counts come from a single analysis verified against the sampled revision before and after reading measures. Project totals are separate. Missing results stay unknown. Wall time includes pacing, monitoring and interruptions. Historical receipts without these fields still render.

## Morning handover

When a scheduled run contains observations, the report leads with one action and links to its receipt where available. It prioritizes reverts and failures, then unfinished work, gate discrepancies, human review and refusals. Expand the remaining items to see each reason and next step. Each item and base revision pair counts once in this section. The overall report counters use the latest disposition per item.

The latest observation shows the revision, gate, new issues and time. A later operational event can make a sample stale. The normal run completion marker alone does not. Elapsed time and wait events are separate measurements. The report does not infer productive hours. Older reports without samples keep their original layout.
