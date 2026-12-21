# Night Crew environment smoke test

**21 December 2026 · Windows ARM64 · Setup only**

Omega recovered a killed cookbook workflow in a fresh process. Tirion ran without a terminal and reported both tested errors correctly. A successful model-backed edit is pending the owner's provider selection. These checks do not count toward the six-hour run or the product recovery demonstration.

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

The test used a scratch directory, an isolated Tirion home, no inherited provider credentials, closed stdin and separate stdout and stderr pipes. No model account was connected, no model call was made and no terminal was attached.

| Invocation | Exit | stdout | stderr |
| --- | --- | --- | --- |
| `tirion --prompt "@missing-night-crew-input.txt"` | 1 | Empty | Missing prompt file diagnostic |
| `tirion --prompt "Print only HELLO." --format result-json --prompt-permission-mode fail-on-ask --timeout 20` | 1 | One JSON object with failed outcome, zero tool calls and zero model steps | No provider configured |
| Successful one-line file creation | Pending | Unmeasured | Unmeasured |

Both failure paths terminated without asking for input. An early input failure can leave stdout empty even though a model-configuration failure produces a structured result. The [headless reference](https://www.tirioncode.com/docs/automation/) documents exit 0 for completion. This has yet to be observed with a connected model here.

After the owner configures Tirion, repeat the test from an empty scratch folder using the configured profile, without a TTY. Capture both streams and the exit code independently.

```powershell
tirion --prompt "Create hello.js containing only console.log('hello');" --format result-json --prompt-permission-mode fail-on-ask --timeout 120
node hello.js
```

Require a completed outcome, exit 0, the expected file and exactly one output line containing `hello`. A command that only returns text does not pass the file-write test.

## Omega setup and platform caveat

- `npm i -g @future-agi/omega --ignore-scripts --no-fund --no-audit` installed the CLI.
- `omega setup` exited 0 without a TTY. It detected the presence of `OPENAI_API_KEY` and named `gpt-4o`. This was discovery only. No key was displayed, entered or validated against a live provider.
- `omega init my-night-shift` exited 0 and created 25 files in a scratch folder using the echo model. The template has an approval step, so it cannot serve as an unattended run as generated.
- The starter reported that Windows cannot isolate shell networking locally and Docker did not answer. Keep shell execution disabled in that starter until an isolated runtime has been verified. No application-control block occurred in these tests.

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

- [Recipe 41](https://github.com/future-agi/omega/tree/76cf07dcc8e7d4f84b9d1e8d073574a351e07bdf/examples/cookbook/41-nightly-scheduled-agent) was reviewed. Its scheduler persists the last successful due time in `nightly.schedule.json` and uses `.omega/runs.sqlite` for the queue. No scheduled task was installed.
- [Recipe 52](https://github.com/future-agi/omega/tree/76cf07dcc8e7d4f84b9d1e8d073574a351e07bdf/examples/cookbook/52-supervise-cli-subagents) was reviewed. Its `reviewOnce` library example ran the bundled stand-in reviewer successfully with exit 0. This only verifies a supervised Node worker. Tirion delegation, network isolation and live model access remain unverified.

See [setup status](setup-status.md) for the remaining owner actions.
