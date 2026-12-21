# Two-item Level 1 integration trial

On December 21, 2026, the crew ran against the [owner's fork](https://github.com/kittu181707/night-crew-highlightjs) at [bf225cfc](https://github.com/kittu181707/night-crew-highlightjs/commit/bf225cfc7947021900c3cc6b67af2bd0de716535). This supervised development trial is separate from the unattended six-hour run.

The [trial policy](../runs/level-one-policy.txt) allowed two PRs and zero merges. The supervisor used a local GitHub CLI transport restricted to the fork, with writes limited to Git objects, new Night Crew refs and PRs against main. It selected two packages from the live npm audit. No upstream repository or default branch was changed. The checked-in owner policy remains at Level 0.

## First attempt

The [initial log](../runs/level-one.jsonl) includes a restart and an interruption. Tirion returned completed proposals, but a background trace uploader held the temporary Windows profile open during cleanup. The early worker grouped that failure under BUILD_FAILED. The [first receipt](../runs/level-one/dep-7a4fd9756a62e845-bf225cfc7947021900c3cc6b67af2bd0de716535.json) records three attempts and needs_human. No PR was opened. We stopped during the next item, disabled trace uploads in worker processes and started a separate run. The current worker reports proposal errors separately.

## Completed run

The [second log](../runs/level-one-b.jsonl) spans 08:43:32 to 08:48:21 UTC. Each proposal came from headless Tirion with the Groq fallback. Omega ran all six roles. The Merger had no write authority at this trust level.

| Proposed update | Fork PR | Evidence | SonarQube |
| --- | --- | --- | --- |
| ansis 4.5.0 to 4.6.0 | [#1](https://github.com/kittu181707/night-crew-highlightjs/pull/1) | [Receipt](../runs/level-one-b/dep-7a4fd9756a62e845-bf225cfc7947021900c3cc6b67af2bd0de716535.json) | [OK, zero new issues](https://sonarcloud.io/dashboard?id=kittu181707_night-crew-highlightjs&pullRequest=1) |
| TypeScript 5.7.2 to 5.9.3 | [#2](https://github.com/kittu181707/night-crew-highlightjs/pull/2) | [Receipt](../runs/level-one-b/dep-8014507cc4e63f82-bf225cfc7947021900c3cc6b67af2bd0de716535.json) | [OK, zero new issues](https://sonarcloud.io/dashboard?id=kittu181707_night-crew-highlightjs&pullRequest=2) |

Each diff changed 16 lines in two files. Separate clean builds of the baseline and both PR heads each yielded 1,841 passing tests, three pending tests, zero failures and 155 static assertion matches. The receipts bind each gate to its exact head. The files retain their original format from the trial. Later code adds agent identities and attempt strategies. Level 2 was wired after both PR checks, and tested with simulated service responses only.
