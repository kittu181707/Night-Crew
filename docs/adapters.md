# Service boundaries

The adapters in [src/adapters](../src/adapters) accept injected transports so the suite never needs credentials. Run `npm run check` with Node 22.18 or later. Keep the checkout and its settings trusted. The target repository must be a separate public fork controlled by the configured owner.

## Repository and analysis

GitHub reads regular files from immutable Git trees and refuses truncated responses. It creates a single-parent commit and a new `nightcrew/` ref. It never force-pushes or edits an existing PR branch. Every mutation checks the fork, owner, default branch, trust level and locked policy. The workflow must supply a reviewed change and enforce usage limits. Use a fine-grained token limited to the fork with Contents and Pull requests write permissions. Never pass it to a worker.

The SonarQube Cloud client pages through unresolved issues and discards free text. For PRs it checks the analysis revision before and after reading the quality gate and issue count. A missing analysis, a timeout, a changed head or a failed request cannot grant approval. For the default branch it requires the latest analysis to match the exact squash revision and checks its ID again after reading the gate and the branch’s `new_violations` measure. This count refers to the configured Sonar new-code period. It may include changes outside the PR. An unavailable or malformed count stays `null` and cannot pass verification.

## Build and proposal

- The npm adapter reads direct outdated packages from JSON, including exit status 1. Triage decides which updates are eligible.
- Docker must run Linux containers. The default image is `node:24-bookworm`. A fresh named volume holds each checkout. No host directory is mounted. Git and npm downloads need network access. Installation disables lifecycle scripts. The build and tests run offline as the node user with dropped capabilities and resource limits.
- Tirion receives only one source file or one direct version declaration on stdin. File and shell tools are unavailable. The caller checks the exit status, structured outcome, zero tool calls and bounded output before considering a proposal. Dependency changes preserve the existing range prefix and npm regenerates the lockfile separately. The worker uses the configured Tirion account by default. An explicitly supplied Groq key and model select a temporary provider profile for that invocation. The key is passed through the environment and never written to the profile.
- The GitHub merge API accepts an expected head SHA but cannot atomically pin the base. Enforce up-to-date branches with repository rules before using automatic merges. A red squash can be undone by a new commit restoring its parent's tree only while the default branch still points to that squash.

## Project options

The verifier reads the tracked root lockfile and `package.json` scripts. It accepts npm, pnpm and Yarn Classic. Pin pnpm or Yarn Classic using `packageManager` and use a Node image with Corepack. Ambiguous lockfiles and missing test scripts block verification. Dependency discovery, regeneration and structural lockfile validation currently support npm only. Sonar source edits are limited to eligible production JavaScript.

Pass `project` to `runMaintenance` to set `nodeImage`, require a particular `manager`, choose `buildScript` and `testScript`, or add relative `testDirectories`. By default the verifier runs the build script when declared, then the test script. It accepts one consistent Mocha, Node TAP/spec, Jest or Vitest summary. A nonzero process exit, missing result or ambiguous count fails verification.

The assertion count is a static comparison of common assertion patterns in tracked JS and TS test files. It can include comments and miss custom assertion helpers. It does not count executed assertions. On the original fork revision the wider file search found 159 matches. Earlier receipts still show 155 under the older search, so compare counts only within the same verifier version.
