# Isolated rollback test

The [receipt](../runs/rollback-e362c4e1-c31e-476f-903b-83b9c00b17f1.json) records three real SonarQube Community Build analyses in a disposable Git repository on December 21, 2026. This is a deliberate failure test. It is separate from the public fork, the production Cloud gate and the unattended run.

| Revision | Local gate | Open issues |
| --- | --- | --- |
| Original `ae33293e` | OK | 0 |
| Squashed fault `c8e012b0` | ERROR | 1 |
| Automatic revert `205f7b9d` | OK | 0 |

The harness creates a clean comparison function, then squashes an intentional self-comparison into local main. The test gate rejects any open issue. The production post-merge watcher reads the result for the exact squash. Its local Git adapter executes `git revert --no-edit`. The final tree ID matches the original. Because the original project was clean, the first new issue is also the entire open issue count.

The test begins at the post-merge boundary and exercises no public GitHub mutations. The normal PR checks are covered separately. The receipt retains the analysis IDs and measurements. The local server and repository are disposable.

## Public fork status

Only the isolated fault test above proves a real red gate followed by an automatic revert and restored tree. The first [Level 2 trial](supervised.md#level-2-dependency-trial) and the [recovery trial](supervised.md#recovery-after-a-policy-refusal) stopped before publication. The [December 23 review](supervised.md#december-23-level-2-review) proved a real public squash pinned to the verified PR head, matching tree and parent, and a clean post-merge Cloud gate. A red public gate and public revert remain untested. No fault was introduced on the public fork.

## Reproduce

After the normal install and build, use `npm run rollback-test` with Git and Docker running Linux containers. The script uses the official `sonarqube:community` and `sonarsource/sonar-scanner-cli:latest` images. Allow several minutes per scan on ARM hosts with x64 emulation. It publishes a loopback-only port, changes the disposable server's initial password, runs the scans and stops its container. It writes a new test receipt under `runs/rollback-*.json` on success. Keep this test outside the six-hour run.
