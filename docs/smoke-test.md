# Night Crew environment smoke test

**21 December 2026 · Windows ARM64 · Setup only**

Omega recovered a killed cookbook workflow in a fresh process. Tirion ran without a terminal and reported both tested errors correctly. A live ChatGPT-backed edit created a working one-line script. These checks do not count toward the six-hour run or the product recovery demonstration.

## Machines and tools

| Component | Observed version or result |
| --- | --- |
| OS | Windows 11 Home Single Language, ARM64, 26H2 build 26300.10253 |
| Shell | PowerShell 7.7.0 |
| Runtime | Node.js 24.19.0 and npm 11.17.0. Node exceeds the 22.18 minimum. |
| Git and GitHub CLI | Git 2.53.0.windows.2 and gh 2.101.0. Existing GitHub session had access to the empty public repository. |
| Tirion CLI | 0.5.0.983+a793bae22837, native ARM64, valid SonarSource US, Inc. signature |
| Omega | Global CLI @future-agi/omega 1.8.3 and scratch @future-agi/omega-core 1.8.3 |
| Fallback | Ubuntu 24.04.1 on WSL2 is available. All measured tests ran on Windows. |

The [Windows installer](https://github.com/tirioncode/tirion/blob/main/install.ps1) and [release helper](https://github.com/tirioncode/tirion/blob/v0.5.0.983/installer/install.ps1) were inspected before installation. The installer ran from disk with `-Version 0.5.0.983 -NoApp`. New shells should find `tirion` on the user PATH. npm lifecycle scripts were disabled during the Omega installs.

## Tirion headless checks

The test used a scratch directory, an isolated Tirion home, no inherited provider credentials, closed stdin and separate stdout and stderr pipes for the two negative cases. Those two cases made no model calls. The positive case used the authenticated ChatGPT profile with the same non-interactive stream arrangement.

| Invocation | Exit | stdout | stderr |
| --- | --- | --- | --- |
| `tirion --prompt "@missing-night-crew-input.txt"` | 1 | Empty | Missing prompt file diagnostic |
| `tirion --prompt "Print only HELLO." --format result-json --prompt-permission-mode fail-on-ask --timeout 20` | 1 | One JSON object with failed outcome, zero tool calls and zero model steps | No provider configured |
| ChatGPT profile, one-line file creation | 0 | JSON result, completed, two model steps and one tool call | 196 bytes of diagnostics |

Both failure paths terminated without asking for input. An early input failure can leave stdout empty even though a model-configuration failure produces a structured result. The [headless reference](https://www.tirioncode.com/docs/automation/) describes the exit codes and structured output.

The Build role used `profile:chatgpt/gpt-6.1-sol`. Tirion reported an active OAuth session. The first login attempt failed because the profile did not exist. Setting the provider alone also left authentication unconfigured. The user profile passed `tirion config validate` after choosing ChatGPT OAuth. An interactive setup launch required a terminal capable of rendering the UI.

The successful test ran with stdin closed, two output pipes, no API keys inherited and a 120-second limit. The file contents matched the requested line before execution. Node printed exactly `hello` and exited 0.

```powershell
tirion --prompt "Use your file editing tool to create hello.js in the current directory containing only console.log('hello'); on a single line. Do not run any commands or access other files. Respond with DONE only." --format result-json --prompt-permission-mode fail-on-ask --timeout 120
node hello.js
```

## Provider readiness and SonarQube

| Check | Observed result |
| --- | --- |
| Gemini | Model listing returned HTTP 200 and included `gemini-3.1-flash-lite`. |
| Groq | Model listing returned HTTP 200 and included `openai/gpt-oss-120b` and `qwen/qwen3.8-27b`. |
| Omega provider discovery | Separate noninteractive `omega setup --provider google` and `omega setup --provider groq` checks exited 0. Each received only its corresponding model credential. |
| SonarQube Cloud | The [public main branch](https://sonarcloud.io/summary/overall?id=kittu181707_Night-Crew) initially had no computed gate. Analysis of setup commit `6890769` later returned `OK`. GitHub showed SonarCloud Code Analysis as successful. |
| Sonar API | A local credential passed authentication. Authenticated requests returned HTTP 200 for the current user, project, issues and quality gate. |

**Fallback test.** Omega's `withModelFallbacks` wrapped two `ChatCompletionsCompatibleProvider` instances in a scratch check. The primary transport returned a simulated HTTP 429 before any Gemini request left the machine. Omega switched once to Groq. A single live `openai/gpt-oss-120b` request returned HTTP 200 and the requested word `READY`. No repository data was sent. Gemini generation, sustained capacity and real quota exhaustion were outside this test.

The successful gate covers only the setup skeleton. It must be checked again after implementing the product.

## Omega setup and platform caveat

- `npm i -g @future-agi/omega --ignore-scripts --no-fund --no-audit` installed the CLI.
- `omega setup` exited 0 without a TTY. It detected the presence of `OPENAI_API_KEY` and named `gpt-4o`. This was discovery only. No key was displayed, entered or validated against a live provider.
- `omega init my-night-shift` exited 0 and created 25 files in a scratch folder using the echo model. The template has an approval step, so it cannot serve as an unattended run as generated.
- The starter reported that Windows cannot isolate shell networking locally and Docker did not answer. The first starter was left untouched. No application-control block occurred.
- After starting Docker Desktop, `omega init isolated-check --sandbox docker` reported a ready sandbox. The generated starter used full networking by default. The scratch configuration was changed to `none` and passed `omega validate --spec omega.agent.json`.
- Built the reviewed `omega-agent-sandbox:latest` image and ran a probe using Omega’s `DockerSandbox` with networking disabled and environment inheritance off. Node 22.24.0 ran as UID 1000 with only the loopback interface. The probe rejected inherited key or token variables and exited 0.

## Kill and resume

Source revision [76cf07d](https://github.com/future-agi/omega/tree/76cf07dcc8e7d4f84b9d1e8d073574a351e07bdf/examples/cookbook). The cookbook uses workspace import aliases. In scratch copies only, imports of `@omega/core` and its testing entry point were mapped to `@future-agi/omega-core` and `@future-agi/omega-core/testing`. No package from the `@omega` scope was installed.

[Recipe 39](https://github.com/future-agi/omega/tree/76cf07dcc8e7d4f84b9d1e8d073574a351e07bdf/examples/cookbook/39-crash-safe-workflow) ran twice with its scripted model and simulated order tools. The process termination was real. The first run used the recipe's own child-process kill and resume and exited 0. In the second run a driver killed the blocked workflow child, saved the pre-resume snapshot and exited. A separate Node process loaded the checkpoint and finished with exit 0.

| Observation | Before restart | After restart |
| --- | --- | --- |
| Checkpoint | After superstep 2 | Finished at superstep 5 |
| Work executed | Input, stock check, charge, then killed during courier booking | Courier booking, confirmation, final output |
| Stock attempts, cumulative | 2, including the simulated retry | 2 |
| Charges, cumulative | 1 | 1 |
| Courier attempts, cumulative | 1 | 2, both with the same idempotency key |

The completed stock and charge steps were preserved. The interrupted call ran again. Omega emitted `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT`. Before a real workflow performs a PR or merge, it will need durable tracking and a check against GitHub for an already completed operation.

### Where the files went

The recipe's event handler writes a temporary file and renames it to `checkpoint.json`. The example chooses this location. There is no implicit permanent store in this test.

- The default run used `%TEMP%\omega-cookbook-39-<random>\checkpoint.json`. Its helper removes that directory on exit.
- The second run retained `work/smoke/recovery-01/` under the setup workspace, alongside the repository checkout's parent directory. From the repository root this is `../smoke/recovery-01/`.
- `before-resume.json` holds the copied pre-restart state. `checkpoint.json` holds the finished state. `checkpoints.jsonl` lists transitions and `effects.jsonl` records simulated calls. These are local scratch artifacts.

## Other cookbook checks

- [Recipe 41](https://github.com/future-agi/omega/tree/76cf07dcc8e7d4f84b9d1e8d073574a351e07bdf/examples/cookbook/41-nightly-scheduled-agent) was run with its simulated clock and echo model. The scratch copy pointed to the published CLI launcher. Each simulated night ran once and a repeated queue request was suppressed. The first run ended with a Windows `EPERM` while cleaning up the temporary folder. A rerun using an explicit scratch directory passed the scheduling assertions and exited 0. Its scheduler persists the last successful due time in `nightly.schedule.json` and uses `.omega/runs.sqlite` for the queue. No scheduled task was installed.
- [Recipe 52](https://github.com/future-agi/omega/tree/76cf07dcc8e7d4f84b9d1e8d073574a351e07bdf/examples/cookbook/52-supervise-cli-subagents) was reviewed. Its `reviewOnce` library example ran the bundled stand-in reviewer successfully with exit 0. A second test used a real Tirion profile with `--prompt -`, JSON output and refusal on approval requests. Omega recorded five events and exit 0. The scratch script matched the expected one-line source and printed `omega-ok` when executed. This trusted local worker test was separate from the offline Docker probe.

See [setup status](setup-status.md) for reproduction steps and later milestones.
