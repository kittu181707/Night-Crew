# Supervised fork trials

## Earlier evidence

The earlier [Level 1 trials](level-one-trial.md) have separate IDs. `level-one` was interrupted and `level-one-b` opened PRs [#1](https://github.com/kittu181707/night-crew-highlightjs/pull/1) and [#2](https://github.com/kittu181707/night-crew-highlightjs/pull/2). Each is a supervised trial, not qualifying unattended evidence. Neither PR came from the trials below. The [isolated rollback test](rollback.md) used a deliberately staged local fault.

## JavaScript S8786, Level 1

Each invocation used one eligible finding, `sonar-088e055130cb0479` at `src/languages/brainfuck.js` line 24 on `bf225cfc7947021900c3cc6b67af2bd0de716535`. The trial driver restricts discovery to that ID, leaves all approvals to the crew and records the proposed patch before review. Each policy lives under `policies/trials`. The matching journal, receipt, trace and report live under `runs`.

| ID | Classification | Result |
| --- | --- | --- |
| [trial-sonar-one](../runs/trial-sonar-one) | supervised trial, not qualifying unattended evidence | Triage deferred before Tirion. |
| [trial-sonar-two](../runs/trial-sonar-two) | supervised trial, not qualifying unattended evidence | Supplied pinned source context. Verifier deferred [negative lookbehind](../runs/trial-sonar-two/tirion-1.patch), 1 addition and 1 deletion of 80 allowed. |
| [trial-sonar-three](../runs/trial-sonar-three) | supervised trial, not qualifying unattended evidence | Added review context and a compatibility constraint. Verifier deferred [positive lookahead](../runs/trial-sonar-three/tirion-1.patch), 1 addition and 1 deletion of 80 allowed. |

All three ended with `AGENT_DEFERRED`. The decisions contain no rationale. My review found a browser compatibility risk in the second trial. The third proposal repeats the same character predicate and still allows an unanchored search to restart at successive spaces. Neither proves removal of the finding. No baseline or head suite, PR, or PR gate was reached. Stopped after three invocations and disabled source fixes for overnight use. The [overnight policy](overnight.md) was re-frozen after the schedule change.

## Fresh-clone retries

A suite failure gets one retry on the same revision, in another disposable clone. See `flaky_retry` on the receipt and in both report views. The first result is journaled before dispatch. A missing retry result after dispatch stops the item. Failed setup, install and build steps stay separate. Counts and gate rules apply after a successful retry. The preflight prints the first failure to stderr and includes both results on recovery.

The diagnostic parser recovered all three recorded YAML timing assertions (1181, 1043 and 1009 ms against 1000 ms). It retains bounded Mocha titles and recognized error messages, withholding unfamiliar text that could copy secrets. The recovery and second-failure cases in `test/flaky-retry.test.ts` are controlled tests. A local check timed out in the separate SIGKILL integration test under load. The project now runs two test workers with the same 20-second child timeout and coverage limits.

## Level 2 dependency trial

[trial-merge-one](../runs/trial-merge-one) — supervised trial, not qualifying unattended evidence. The [separate policy](../policies/trials/trial-merge-one.yml) allowed one PR and one merge. Discovery selected `dep-4b2d2d6623f24820` on the same base as the source trials, a patch from 29.1.0 to 29.1.2 of `@rollup/plugin-commonjs`.

Two Tirion proposal calls failed after 63,653 and 64,696 ms. The adapter records only a generic failure. The [trace](../runs/trial-merge-one/trace.jsonl) cannot distinguish a provider failure from a rejected response. On the next pass the Omega Fixer chose `defer`. Final disposition was `needs_human` with `AGENT_DEFERRED`. No patch was accepted, no branch or PR was published, and no suite, pinned-head merge, merged-tree check or post-merge analysis ran. No manual merge or replacement item followed.

## Route probes

`scripts/routes.js` used the completed Level 2 receipt as the Reporter input. Each route ran separately through `createModel` and the production Omega decision parser. Each had exactly one HTTP request with no cross-provider fallback. No quota or rate-limit error was returned.

| Trial | Classification | Model | HTTP | End-to-end | Valid action |
| --- | --- | --- | --- | --- | --- |
| [trial-route-gemini](../runs/trial-route-gemini/result.json) | supervised trial, not qualifying unattended evidence | gemini-3.1-flash-lite | 200 | 2,378 ms | risk |
| [trial-route-groq](../runs/trial-route-groq/result.json) | supervised trial, not qualifying unattended evidence | openai/gpt-oss-120b | 200 | 526 ms | risk |

Gemini stays first and Groq second. The four fork trials used Groq alone for Omega. In order the three source traces recorded 2, 4 and 4 requests, and the dependency trace recorded 9. All 19 HTTP responses were 200. Tirion made four separate worker invocations, two of which failed. Its provider usage is separate from the Omega counts.

The mean of 4.75 Omega requests per item would imply 95 requests at 20 starts. Repeating the dependency trial's nine requests at every start would use 180. These are scenarios, not limits. The trials constrained Scout to one choice. A larger queue can add a Scout call, and a successful proposal can add a merge decision. Retries and provider fallback can add more. No route probe establishes daily quota, token availability, price or sustained uptime.

## Windows worker check

[trial-host-tirion](../runs/trial-host-tirion) — supervised trial, not qualifying unattended evidence. The isolated, tool-free `tirion --prompt` challenge exited 1 after 66,841 ms with a rate or usage limit indication. This does not establish the cause of the earlier two failed edits. Headless readiness failed. No second profile or manual substitute was used. See the [Windows checklist](overnight.md#windows-launch-checklist) before launch.

## December 22 worker checks

| Trial | Classification | Result |
| --- | --- | --- |
| [trial-worker-route-dec22](../runs/trial-worker-route-dec22/result.json) | supervised trial, not qualifying unattended evidence | The local profile answered the random challenge in 7,907 ms. The secondary route was never needed. |
| [trial-worker-groq-dec22](../runs/trial-worker-groq-dec22/result.json) | supervised trial, not qualifying unattended evidence | Tirion with Groq answered an independent challenge in 2,621 ms. |
| [trial-worker-edit-dec22](../runs/trial-worker-edit-dec22/result.json) | supervised trial, not qualifying unattended evidence | Tirion with Groq returned an accepted [manifest edit](../runs/trial-worker-edit-dec22/proposal.patch) on the earlier pinned base. The declaration moved from ^29.0.3 to ^29.1.2. The prior installed version was 29.1.0. |

These probes did not create branches, refresh the lockfile, run the target suite or attempt a merge. The provider switch under failure is covered by controlled tests. Neither the cause of the earlier failures nor sustained quota is established. Repeat the configured probe within one hour of launch.

## Autonomous Level 2 selection on December 22

[trial-merge-auto](../runs/trial-merge-auto) — supervised trial, not qualifying unattended evidence. The operator launched one item under a [separate policy](../policies/trials/trial-merge-auto.yml) with one PR and one merge allowed. Tirion implemented the automatic discovery mode and wrote the [manifest patch](../runs/trial-merge-auto/tirion-1.patch). The [trace](../runs/trial-merge-auto/trace.jsonl) records the green baseline at bf225cfc, seven eligible choices and the two existing PRs excluded. No package ID was supplied. Gemini served all five Omega choices. Scout chose @rollup/plugin-commonjs, Triage proceeded, Fixer chose minimal, Verifier requested independent checks and Reporter chose risk.

The [journal](../runs/trial-merge-auto.jsonl) ended in REFUSED_BY_TRIAGE. This is the generic policy refusal code. The model had requested verification. The deterministic check stopped publication. No branch, test suite, PR, merger decision, squash or post-merge gate followed. The earlier PRs remained untouched.

A separate read-only diagnosis reapplied the recorded patch to the pinned manifest and ran a fresh Docker lockfile refresh. It reproduced the refusal. The target lock entry changed its dependencies field alongside version, resolved and integrity. The [29.1.0 metadata](https://registry.npmjs.org/@rollup%2fplugin-commonjs/29.1.0) requires picomatch ^4.0.2 and [29.1.2](https://registry.npmjs.org/@rollup%2fplugin-commonjs/29.1.2) requires ^4.0.4. The [policy](../src/policy/dependencies.ts) requires that field to remain identical. The original trace did not retain the generated lockfile. No alternative package was substituted or policy changed.

## Recovery after a policy refusal

[trial-merge-recovery](../runs/trial-merge-recovery) — supervised trial, not qualifying unattended evidence. [Journal](../runs/trial-merge-recovery.jsonl) · [Trace](../runs/trial-merge-recovery/trace.jsonl) · [Policy](../policies/trials/trial-merge-recovery.yml)

The operator launched the recovery mode once on December 22. The baseline gate matched bf225cfc. Seven eligible candidates remained after existing PRs #1 and #2 were excluded. Omega chose each item from the remaining queue. The same policy digest as trial-merge-auto kept the one-PR and one-merge limits.

| In selection order | Decision | Result |
| --- | --- | --- |
| @rollup/plugin-commonjs | Dependency requirements changed | Refused before publication |
| @rollup/plugin-node-resolve | Dependency requirements changed | Refused before publication |
| @typescript-eslint/eslint-plugin | Diff exceeded limits | Refused before publication |
| @typescript-eslint/parser | Diff exceeded limits | Refused before publication |
| glob | Three invalid input attempts | Stopped for review |

Four refusals led to four fresh Scout decisions. The remaining two candidates were never started. No target branch, suite, PR, merge or post-merge gate was reached. The trace records Gemini returning 27 successful responses, one HTTP 503 and two failed requests around the 25-second timeout. Groq returned three successful responses as Omega's fallback. Tirion used its local profile for the four accepted manifest proposals. The fifth item's adapter rejected the input before any model invocation. The trace's tirion_started marks adapter entry. See the worker field on each receipt for actual provider calls.

### Recovery boundaries

The supervised driver accepts recover-dependencies with a fresh trial ID and matching policy under policies/trials. It requires Level 2, only dependency updates, one PR and one merge. It reuses the persisted queue. Only REFUSED_BY_TRIAGE and DIFF_TOO_LARGE refusals with no prepared head, publication or usage permit another candidate. A changed base aborts recovery. Worker exhaustion, deferrals, failed checks and any PR stop further selection. Each proposal patch has its item ID and attempt number. The ordinary overnight loop retains its own schedule, pacing and limits.

### Direct dependency parser correction

[trial-manifest-scope](../runs/trial-manifest-scope) — supervised trial, not qualifying unattended evidence. The earlier line matcher counted both the direct glob declaration and Mocha's nested override. After the recovery trial stopped, the adapter was changed to locate a unique direct dependency by its parsed source range. It rejects duplicate keys and conflicting direct sections. A separate isolated [Tirion patch](../runs/trial-manifest-scope/proposal.patch) changed only the direct version from ^15.0.2 to ^15.0.9. The probe took 5,930 ms. It did not validate lockfile eligibility or run the merge workflow. The recovery trial used the earlier parser and its receipts remain unchanged.

### December 23 dependency recovery

[trial-merge-dec23](../runs/trial-merge-dec23/index.html) — supervised trial, not qualifying unattended evidence. The [trace](../runs/trial-merge-dec23/trace.jsonl) records the clean baseline at bf225cfc, the two existing PRs excluded by discovery and seven eligible choices. All seven produced Tirion patches. The two Rollup plugins and glob changed dependency requirements. Rollup, the TypeScript ESLint parser and plugin, and jsdom exceeded the diff limit. The corrected parser handled glob successfully. All seven proposals were refused before publication. This trial exercised neither the fresh-clone suites nor a public merge.

### Supervised review of existing PRs

The optional promote-dependencies command accepts an explicit source run and an owner-approved comma-separated PR list. It requires a fresh trial ID and a separate Level 2 policy limited to one PR and one merge. A clean main analysis and fresh npm inventory must still agree with the receipts, branch names, base, PRs and heads. Omega Scout gets all approved candidates and selects one. Tirion regenerates the proposal. The refreshed files must match the existing PR byte for byte and pass ordinary verification, including fresh Docker suites and the current SonarQube PR gate. The crew charges the existing PR against the single policy slot. The driver disables branch and PR creation. The Merger can hold or squash, with the standard post-merge watch and rollback rules. The overnight launcher has no promotion option.

### December 23 Level 2 review

**trial-promote-dec23** — supervised trial, not qualifying unattended evidence. The owner authorized the crew to choose between its existing Level 1 PRs [#1](https://github.com/kittu181707/night-crew-highlightjs/pull/1) and [#2](https://github.com/kittu181707/night-crew-highlightjs/pull/2). The [driver](../scripts/supervised.js) ran at Night Crew revision e31fb7f under a [single-merge policy](../policies/trials/trial-promote-dec23.yml). Both candidates matched live npm discovery and their original receipts. The [trace](../runs/trial-promote-dec23/trace.jsonl) records the pinned heads. Omega chose ansis. Only the selected PR went through fresh verification.

Local Tirion reproduced the [manifest edit](../runs/trial-promote-dec23/tirion-1.patch) on its first attempt. The locked version moved from 4.5.0 to 4.6.0. The two files matched the PR exactly, with 8 additions and 8 removals against an 80-line cap. No other lock entries or target requirement entries changed. Fresh Docker runs on the base and proposed head each recorded 1,844 tests, 3 skipped, 0 failed and 159 static assertion matches.

SonarQube Cloud returned OK and zero new issues twice for d0fdc287. Omega's Merger requested a squash pinned to that head. GitHub returned [607918db](https://github.com/kittu181707/night-crew-highlightjs/commit/607918db9df9e0af30881e381413509ea200e6c9). Both commits have tree 9a1f5639bf13cd141e130a118e82cba86dfecdd8 and sole parent bf225cfc7947021900c3cc6b67af2bd0de716535. PR #2 remained open. A subsequent read-only lookup correctly recognized that open item after main advanced.

The post-merge main gate matched 607918db and returned OK with zero new issues at 00:58:30 UTC. All six recorded choices came from the model, including merge. See the [Morning Report](../runs/trial-promote-dec23/index.html), [receipt](../runs/trial-promote-dec23/dep-7a4fd9756a62e845-bf225cfc7947021900c3cc6b67af2bd0de716535.json) and [event log](../runs/trial-promote-dec23.jsonl). No rollback was required.
## December 23 live recovery drill

The [trial policy](../policies/trials/trial-publish-drill.yml) allowed one new PR and one merge. The operator supplied a run ID only. The [live trace](../runs/trial-publish-drill/trace.jsonl) shows one existing PR excluded and seven remaining choices. Previews found one viable candidate, refused five and failed one duplicate lookup. Scout received all seven choices. Six decisions in the [receipt](../runs/trial-publish-drill/dep-4b2d2d6623f24820-607918db9df9e0af30881e381413509ea200e6c9.json) came from model calls.

The [supervisor](../runs/trial-publish-drill/drill.jsonl) confirmed the branch and absence of a PR, killed the worker at 04:09:12 UTC and restarted it under a new process ID. The [Omega log](../runs/trial-publish-drill.jsonl) resumes at verification. The crew tested both revisions, opened [PR #3](https://github.com/kittu181707/night-crew-highlightjs/pull/3), checked the exact PR gate twice and squashed it. The [resulting commit](https://github.com/kittu181707/night-crew-highlightjs/commit/b7a93a58316c9dcb70511ad036681fe4785ce540) matched the tested tree and the pinned parent. Its gate passed with zero new issues.

This supervised drill lasted about eight minutes. It establishes recovery across a real branch write. Public revert-on-red and six unattended hours require separate evidence.

## Review-only Sonar fix

The operator selected one live S6861 finding for a supervised Level 1 trial. The [first proposal](../runs/trial-review-binding/tirion-1.patch) also removed a leading blank line. The two-line limit blocked it. Tirion then updated the worker to preserve missing boundary line breaks. With the same policy and a fresh source read, the [second proposal](../runs/trial-review-binding-retry/tirion-1.patch) changed just the export from `var` to `const`.

The [trace](../runs/trial-review-binding-retry/trace.jsonl) records a baseline failure, its single successful retry and a passing candidate suite. The original baseline timing was 1,010 ms against a 1,000 ms limit. Both passing suites reported 1,844 tests, three skipped, zero failed and 159 assertions.

The crew opened [PR #4](https://github.com/kittu181707/night-crew-highlightjs/pull/4) for review. In the [receipt](../runs/trial-review-binding-retry/sonar-77829b836cbe2aed-b7a93a58316c9dcb70511ad036681fe4785ce540.json), the quality gate is `OK` with zero new issues. The original issue was absent from the resolved findings response on the pinned revision. Its resolution remains unverified. The original receipt used the generic reason `GATE_FAILED` for that missing evidence. The disposition is `needs_human`. No merge was permitted.

### Repeat the local issue check

The independent replay uses a disposable SonarQube Community server. With Docker running and the images available locally, run the following from the repository root.

```sh
docker pull sonarqube:community
docker pull sonarsource/sonar-scanner-cli:latest
node --test test/replay-finding.test.js
node scripts/replay-finding.js trial-review-binding-retry
```

It checks the public PR revisions against the receipt and the original issue against Cloud. It then analyzes the one affected file at both revisions in a fresh local project with the same rule active. The local issue key must go from open to fixed with no unresolved match remaining. The JSON receipt records both image IDs. Tags can move, and any change to the live PR base or head causes the replay to stop. A local result cannot authorize a merge or establish that Cloud closed its own issue. Run this separately from an unattended shift.

In the published replay receipt, the issue and profile fields named key are labeled issueId and profileId to distinguish public identifiers from credentials. Their values are unchanged.
