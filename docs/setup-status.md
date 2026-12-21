# Night Crew setup status

**21 December 2026** · [Measured results](smoke-test.md) · [Event rules](https://www.wemakedevs.org/hackathons/nightshift/rules)

**The development environment is ready.** The TypeScript build and local event log are available. No overnight maintenance run has started.

| Status | Check | Observed result |
| --- | --- | --- |
| Done | Windows ARM64, Node, npm and GitHub CLI | Native tools work. The signed-in GitHub account can push to this repository. |
| Done | Tirion and ChatGPT OAuth | Headless creation, execution and both negative tests passed. Omega also supervised a successful Tirion edit in scratch space. |
| Done | Omega and provider credentials | Gemini and Groq accepted model-list requests. Omega detected both credentials independently. Gemini generation was deliberately skipped. |
| Done | Fallback routing | A simulated primary rate limit led to one live Groq response. |
| Done | Omega cookbooks 39, 41 and 52 | Crash recovery, simulated scheduling and command-line delegation passed. |
| Done | Docker isolation | Omega ran a non-root container with no external network and no inherited provider keys. |
| Done | SonarQube Cloud | The API confirmed authentication, the project identity and access to issues and gate status. GitHub reported a successful analysis for setup commit `6890769`. |
| Done | Event registration and Omega star | Confirmed by the owner. |

## Development baseline

- Added a private ESM project for Node 22.18 or newer with exact TypeScript and ESLint development versions and locked dependencies.
- Added strict NodeNext compilation to `dist/src/` and `dist/test/`, recommended flat ESLint rules and built-in Node tests with 90% line and 85% branch coverage gates. The fixed-path build cleanup prevents stale compiled tests from running.
- Added a local append-only JSONL writer and validator with fixed fields, writer-assigned UTC timestamps, bounded attempts, safe labels and rejected unknown fields. Tests cover reopen, separate runs, malformed tails, unsafe inputs and symlink destinations in temporary directories.
- Added read-only, ten-minute GitHub Actions jobs on every push and pull request for Node 22.18.0 and 24.x. They install with `npm ci --ignore-scripts` and run `npm run check`.
- Kept SonarQube Cloud Automatic Analysis separate for pushes and PRs to `main`, with no second scanner or new secret requirement.

Install from the committed, npm-generated `package-lock.json` with `npm ci --ignore-scripts`, then run `npm run check`. See [current GitHub CI results](https://github.com/kittu181707/Night-Crew/actions), the separate [SonarQube dashboard and quality gate](https://sonarcloud.io/summary/overall?id=kittu181707_Night-Crew), [development commands](../README.md#development-baseline) and [run-log usage and trust limits](../README.md#local-run-log-api).

A local interruption check on Windows ARM64 with Node 22.18.0 and 24.19.0 killed a test writer after 25 events. On both versions, the writer reopened the file, appended event 26 and preserved the first 25 entries byte for byte. It also rejected a deliberately incomplete final line without editing the file. This check covered the log only. Omega checkpoint recovery remains a separate milestone.

## Target baseline

The default-branch-only [Highlight.js fork](https://github.com/kittu181707/night-crew-highlightjs) is selected. See the [three read-only candidate evaluations](target-selection.md), [Level 0 owner policy](../nightcrew.yml) and [baseline evidence](../runs/baseline.json). The [policy loader](policy.md) validates these settings and defaults to read-only access. The public baseline is available without credentials.

## Later milestones

- Verify the default SonarQube quality gate on each revision of `main`.
- Before write-enabled work, create a short-lived [fine-grained GitHub token](https://github.com/settings/personal-access-tokens/new) limited to the existing maintenance fork with Contents and Pull requests read/write. The development account's credentials must stay out of unattended workers.
- Measure actual provider usage and available quota before the overnight run. Keep the six-hour evidence, product recovery demonstration and rollback test separate from these setup checks.

## Local setup on another machine

1. Copy `.env.example` to `.env` in the repository root. Set the project key to `kittu181707_Night-Crew`. Generate the local Sonar token under [My Account → Security](https://sonarcloud.io/account/security). Keep tokens out of source control and chat.
2. Install [Tirion](https://www.tirioncode.com/docs/quickstart/). Open a new terminal and run `tirion auth login --setup`. Choose OpenAI and ChatGPT sign-in. Verify with `tirion auth status chatgpt`.
3. Install the Omega CLI from the published scope with `npm install -g @future-agi/omega@1.8.3 --ignore-scripts`. Use a separate scratch directory for `omega init my-night-shift`.
4. Pass only the matching environment variable to each provider check from the ignored file. Gemini uses `GEMINI_API_KEY` and Groq uses `GROQ_API_KEY`. An environment file by itself does not export variables to child processes.
5. For isolated shell checks, start Docker Desktop, initialize a separate starter with `omega init isolated-check --sandbox docker`, review its generated Dockerfile and build the image as instructed by Omega. Set the sandbox network to `none` for offline checks.
6. Run the [local checks](../README.md#development-baseline) and verify CI and the default SonarQube quality gate for the same commit.
