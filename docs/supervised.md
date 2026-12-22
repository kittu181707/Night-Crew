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
