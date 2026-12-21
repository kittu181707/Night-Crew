# Supervised fork trials

## JavaScript S8786, Level 1

Each invocation used one eligible finding, `sonar-088e055130cb0479` at `src/languages/brainfuck.js` line 24 on `bf225cfc7947021900c3cc6b67af2bd0de716535`. The trial driver restricts discovery to that ID, leaves all approvals to the crew and records the proposed patch before review. Each policy lives under `policies/trials`. The matching journal, receipt, trace and report live under `runs`.

| ID | Classification | Result |
| --- | --- | --- |
| [trial-sonar-one](../runs/trial-sonar-one) | supervised trial, not qualifying unattended evidence | Triage deferred before Tirion. |
| [trial-sonar-two](../runs/trial-sonar-two) | supervised trial, not qualifying unattended evidence | Supplied pinned source context. Verifier deferred [negative lookbehind](../runs/trial-sonar-two/tirion-1.patch), 1 addition and 1 deletion of 80 allowed. |
| [trial-sonar-three](../runs/trial-sonar-three) | supervised trial, not qualifying unattended evidence | Added review context and a compatibility constraint. Verifier deferred [positive lookahead](../runs/trial-sonar-three/tirion-1.patch), 1 addition and 1 deletion of 80 allowed. |

All three ended with `AGENT_DEFERRED`. The decisions contain no rationale. My review found a browser compatibility risk in the second trial. The third proposal repeats the same character predicate and still allows an unanchored search to restart at successive spaces. Neither proves removal of the finding. No baseline or head suite, PR, or PR gate was reached. Stopped after three invocations and disabled source fixes for overnight use. The frozen checksum is intentionally stale until the schedule change.

## Fresh-clone retries

A suite failure gets one retry on the same revision, in another disposable clone. See `flaky_retry` on the receipt and in both report views. The first result is journaled before dispatch. A missing retry result after dispatch stops the item. Failed setup, install and build steps stay separate. Counts and gate rules apply after a successful retry. The preflight prints the first failure to stderr and includes both results on recovery.

The diagnostic parser recovered all three recorded YAML timing assertions (1181, 1043 and 1009 ms against 1000 ms). It retains bounded Mocha titles and recognized error messages, withholding unfamiliar text that could copy secrets. The recovery and second-failure cases in `test/flaky-retry.test.ts` are controlled tests. A local check timed out in the separate SIGKILL integration test under load. The project now runs two test workers with the same 20-second child timeout and coverage limits.
