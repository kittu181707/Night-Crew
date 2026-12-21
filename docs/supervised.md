# Supervised fork trials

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
