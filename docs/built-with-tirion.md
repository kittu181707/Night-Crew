# Development with Tirion

Tirion wrote the policy checks, recovery tests and parts of the Omega workflow. At runtime the [Fixer](../src/crew/steps.ts) sends each proposed edit to [Tirion](../src/adapters/tirion.ts) in an isolated workspace. The supervisor handles lockfile synchronization and GitHub writes separately.

| Tirion session | Change |
| --- | --- |
| 4a1cf067 | [Policy loader tests](https://github.com/kittu181707/Night-Crew/blob/7308f12/test/policy-loader.test.ts) |
| 423a84bd | [Worker for the crash recovery test](https://github.com/kittu181707/Night-Crew/blob/994c6d9/test/kill-worker.ts) |
| a84e0a8d, 56a2b9c0 | [Discovery and verification of development minimums](https://github.com/kittu181707/Night-Crew/commit/ab01ff2) |
| 09523c85, c475623c | [Offline evidence checks](../scripts/check-shift.js) |
| 2c100679 | [File selection and report accessibility fixes](https://github.com/kittu181707/Night-Crew/commit/be2a2bf) |

SonarQube Cloud closed [S8707](https://sonarcloud.io/project/issues?id=kittu181707_Night-Crew&open=AaKjxPGwirBHIlrcF9r4) and [S6845](https://sonarcloud.io/project/issues?id=kittu181707_Night-Crew&open=AaKjwU-oR6xQaeylsV8n) after the last change. The [original session index](https://github.com/kittu181707/Night-Crew/blob/be2a2bf/docs/built-with-tirion.md) includes earlier drafts, retries and file comparisons.
