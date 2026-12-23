# Night Crew · December 23 handover

**Review Rollup first.** The proposed 4.70.0 → 4.71.1 update changed 26 dependency requirements and exceeded the diff policy. [Inspect the receipt](../runs/night-1798018200000/dep-5b572252a67b66b0-e3a1391bd3a3093fa43a0808d8efb1bdf9e73d0b.json) before considering a manual update. Keep the automated limits in place.

[Full run log](../runs/night-1798018200000.jsonl) · [All receipts](../runs/night-1798018200000/) · [Policy](../policies/overnight/nightcrew.yml) · [Code at launch](https://github.com/kittu181707/Night-Crew/tree/19ba30c35e4f1f1cc495c1feeb87a4a9d36c7a0f)

![Offline report preview](morning-report.png)

## What changed on the fork

The maintainer allowed three changes to development minimums. The fork now asks for at least the version it already tests, while keeping each caret prefix. An install using the same lockfile gets the same packages. A fresh resolution can no longer select the older minimum.

| Tirion edit | Minimum before → after | PR diff | Exact verification |
| --- | --- | --- | --- |
| @rollup/plugin-json | 6.0.1 → 6.2.0 | [#5](https://github.com/kittu181707/night-crew-highlightjs/pull/5/files) | [Receipt](../runs/night-1798018200000/floor-45f056a11ac4f9c5-b7a93a58316c9dcb70511ad036681fe4785ce540.json) · [Squash](https://github.com/kittu181707/night-crew-highlightjs/commit/9658521f02a9774e0ae49c5a0b0b439e2c057e02) |
| @types/mocha | 10.0.2 → 10.0.10 | [#6](https://github.com/kittu181707/night-crew-highlightjs/pull/6/files) | [Receipt](../runs/night-1798018200000/floor-523abceda2e8dad8-9658521f02a9774e0ae49c5a0b0b439e2c057e02.json) · [Squash](https://github.com/kittu181707/night-crew-highlightjs/commit/9026fe2fb348306e3dd6840f9994a3602a100156) |
| clean-css | 5.3.2 → 5.3.3 | [#7](https://github.com/kittu181707/night-crew-highlightjs/pull/7/files) | [Receipt](../runs/night-1798018200000/floor-759558bfe07fbb1f-9026fe2fb348306e3dd6840f9994a3602a100156.json) · [Squash](https://github.com/kittu181707/night-crew-highlightjs/commit/e3a1391bd3a3093fa43a0808d8efb1bdf9e73d0b) |

Each change touched two declarations across two files. Each before and after suite reported 1,844 tests, three skipped and zero failures. Each PR head and resulting squash has its own passing gate with zero new issues. The three head and squash pairs match GitHub. The [measurements](../runs/night-1798018200000/measurements.json) show nine outdated packages and 202 Sonar findings at both ends. No installed dependency upgrade or Sonar fix is counted in this shift.

## What stopped

| Candidate | Reason | Evidence |
| --- | --- | --- |
| @rollup/plugin-node-resolve | REFUSED_BY_TRIAGE | [Receipt](../runs/night-1798018200000/dep-a656e16e32fe0a8a-e3a1391bd3a3093fa43a0808d8efb1bdf9e73d0b.json) |
| @typescript-eslint/eslint-plugin | DIFF_TOO_LARGE | [Receipt](../runs/night-1798018200000/dep-a36d58a18e74a302-e3a1391bd3a3093fa43a0808d8efb1bdf9e73d0b.json) |
| @typescript-eslint/parser | DIFF_TOO_LARGE | [Receipt](../runs/night-1798018200000/dep-a908697cbf4a3ced-e3a1391bd3a3093fa43a0808d8efb1bdf9e73d0b.json) |
| glob | REFUSED_BY_TRIAGE | [Receipt](../runs/night-1798018200000/dep-87b801c409392a65-e3a1391bd3a3093fa43a0808d8efb1bdf9e73d0b.json) |
| jsdom | REFUSED_BY_TRIAGE | [Receipt](../runs/night-1798018200000/dep-c07559630d22bde0-e3a1391bd3a3093fa43a0808d8efb1bdf9e73d0b.json) |
| rollup | DIFF_TOO_LARGE | [Receipt](../runs/night-1798018200000/dep-5b572252a67b66b0-e3a1391bd3a3093fa43a0808d8efb1bdf9e73d0b.json) |
| typescript | DUPLICATE_WORK | [Receipt](../runs/night-1798018200000/dep-8014507cc4e63f82-e3a1391bd3a3093fa43a0808d8efb1bdf9e73d0b.json) |

Three diffs exceeded policy. Three candidates failed triage. TypeScript already had work in progress. No item ended in failure and no merge required a revert. The [remaining queue](../runs/night-1798018200000/unstarted.txt) was empty.

## How the shift ran

All timestamps below are UTC on December 23, 2026. The local window ran from 15:00:30 to 21:30:38 IST.

| Time | Evidence |
| --- | --- |
| 09:30:30.053 | [Start](../runs/night-1798018200000.jsonl#L1) under the frozen policy. |
| 09:31–10:16 | [Three completed handoffs](../runs/night-1798018200000.jsonl#L2-L43) with a minimum 20 minutes between item starts. |
| 10:32–12:35 | [Seven refusals](../runs/night-1798018200000.jsonl#L44-L145). The last item finished at 12:35:32. |
| 12:35–16:00 | [Monitoring](../runs/night-1798018200000/observe.jsonl) continued after the last item. There were 67 observations across the entire shift. |
| 16:00:38.987 | [Completion](../runs/night-1798018200000.jsonl#L179). Elapsed time was 6h 30m 8.934s, including pacing and monitoring. |

The log records one start, one completion and no resume. The crew ran without operator prompts. The timestamps alone cannot prove absence of human input. The [provider log](../runs/night-1798018200000/provider-usage.jsonl) shows two Gemini network failures, each followed by a successful Groq response. Tirion used the ChatGPT profile for nine completed calls. The receipts contain 50 model decisions and one constraint decision.

## How to check recovery

The qualifying shift was uninterrupted. In a [separate supervised drill](../runs/trial-publish-drill/drill.jsonl), a real worker died after the branch reached GitHub and before the pull request existed. [PR #3](https://github.com/kittu181707/night-crew-highlightjs/pull/3) and the [write trace](../runs/trial-publish-drill/trace.jsonl) show what happened after the restart. See the [repeatable checks](../README.md#test-crash-recovery).

For the interactive report, extract the repository and open `runs/night-1798018200000/index.html` with the rest of the directory intact.

## Other checks

- [PR #4](https://github.com/kittu181707/night-crew-highlightjs/pull/4) stayed open because the Cloud analysis did not confirm resolution of the original issue. A [local SonarQube replay](../runs/replay-4f91d35a-0e0d-48e8-a4bb-0d86638116c1.json) tracked S6861 from open to fixed. The [original review notes](https://github.com/kittu181707/Night-Crew/blob/be2a2bf/docs/supervised.md) document the trial referenced by the frozen policy.
- The [rollback test](../runs/rollback-e362c4e1-c31e-476f-903b-83b9c00b17f1.json) used an isolated repository. The public fork never required a rollback.
