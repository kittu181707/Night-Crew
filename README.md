# Night Crew

Night Crew reviews npm dependency updates on a GitHub fork. It runs the original tests before and after each change and checks the SonarQube gate on the exact pull request commit. The default policy is read-only.

## Try it locally

Use Node.js 22.18 or later, Git and Docker with Linux containers. From the repository root, run:

```sh
npm ci --ignore-scripts
npm run build
npm run dry-run -- kittu181707/night-crew-highlightjs
```

Open the printed HTML report. This preview needs no API keys. You can use any public repository with a root `package-lock.json`.

## How it works

Omega coordinates six agents. Scout finds work, Triage checks the policy and Fixer asks Tirion for an edit. Verifier checks the diff, build and tests. Merger can squash an approved change at Level 2. Reporter records the decision and its evidence.

[Run the agents](docs/crew.md) · [Configure the policy](docs/policy.md) · [SonarQube Cloud](https://sonarcloud.io/summary/overall?id=kittu181707_Night-Crew)

## December 23 run

In 6 hours and 30 minutes, the crew merged three changes to development dependency minimums and refused seven proposals. Installed versions stayed the same. After the queue emptied, the crew monitored the fork for the remaining 3 hours and 25 minutes.

[Run log](runs/night-1798018200000.jsonl) · [Results and receipts](docs/shift.md) · [Pull requests](https://github.com/kittu181707/night-crew-highlightjs/pulls?q=is%3Apr+is%3Amerged)

Open `runs/night-1798018200000/index.html` locally for the Morning Report. Check the saved evidence with:

```sh
node scripts/check-shift.js night-1798018200000
```

## Test crash recovery

After building, run this in PowerShell:

```powershell
$env:NIGHT_CREW_DEMO = '1'
node --test --test-reporter=spec dist/test/kill.test.js
```

The test kills a worker after branch creation and resumes from an Omega checkpoint. It uses local stand-ins for external services and verifies that restarting twice creates no duplicate work. A [separate live drill](runs/trial-publish-drill/drill.jsonl) produced [PR #3](https://github.com/kittu181707/night-crew-highlightjs/pull/3).

## Tools

[Tirion](docs/built-with-tirion.md) was the primary coding tool. Codex helped with integration, testing and documentation. Claude helped with planning and review. Tirion used ChatGPT and Groq. Omega used Gemini with Groq as fallback. We also evaluated Ollama during development.
