# Night Crew setup status

**21 December 2026** · [Measured results](smoke-test.md) · [Event rules](https://www.wemakedevs.org/hackathons/nightshift/rules)

The repository contains setup files only. The six-hour unattended run and the product recovery demonstration are separate milestones.

| Status | Check | Next action |
| --- | --- | --- |
| Done | Windows ARM64, Node, npm and GitHub CLI | Use the tested PowerShell environment. |
| Done | Tirion and ChatGPT OAuth | Headless creation, execution and both negative tests passed. Test delegation from Omega during integration. |
| Done | Omega CLI, scratch init and provider discovery | Both providers accepted model-list requests. Confirm quotas and test generation and fallback before unattended operation. |
| Done | Recipes 39, 41 and 52 | Two kill-and-resume checks passed. Scheduling was reviewed and the stand-in CLI reviewer ran. Keep these separate from product evidence. |
| Failed | Generated starter's isolated shell | Docker was unavailable and Windows could not isolate shell networking locally. Verify an isolated runtime before running untrusted code. |
| Done | Public repository and SonarQube Cloud import | Automatic analysis ran. The gate is still uncomputed on the code-free skeleton. Check again after the first substantive code push. |
| Done | Registration and optional Omega star | Confirmed by the owner. |
| Blocked on owner | SonarQube API token | Generate a token under **My Account → Security** and save it only in local `SONAR_TOKEN`. [Token instructions](https://docs.sonarsource.com/sonarqube-cloud/managing-your-account/managing-tokens). |
| Blocked on owner | GitHub token for the maintenance fork | Wait until the fork exists. Create a short-lived [fine-grained token](https://github.com/settings/personal-access-tokens/new) restricted to that fork with Contents and Pull requests read/write. Save it only in local `GITHUB_TOKEN`. |

## Local setup on another machine

1. Copy `.env.example` to `.env` in the repository root. Set the project key to `kittu181707_Night-Crew`. Keep tokens out of source control and chat.
2. Install [Tirion](https://www.tirioncode.com/docs/quickstart/). Open a new terminal and run `tirion auth login --setup`. Choose OpenAI and ChatGPT sign-in. Verify with `tirion auth status chatgpt`.
3. Install the Omega CLI from the published scope with `npm install -g @future-agi/omega@1.8.3 --ignore-scripts`. Use a separate scratch directory for `omega init my-night-shift`.
4. Pass only the matching environment variable to each provider check from the ignored file. Gemini uses `GEMINI_API_KEY` and Groq uses `GROQ_API_KEY`. An environment file by itself does not export variables to child processes.
5. Keep the default quality gate intact. Add the open-source license and problem-first README before submission.
