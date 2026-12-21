# Night Crew setup status

**21 December 2026** · [Measured results](smoke-test.md) · [Event rules](https://www.wemakedevs.org/hackathons/nightshift/rules)

The checkout contains setup files only. No product code, live maintenance run, account signup or submission has been performed.

| Status | Check | Next action |
| --- | --- | --- |
| Done | Windows ARM64, PowerShell and Node | Use native PowerShell for the tested commands. |
| Done | Tirion CLI and signature | Open a fresh terminal to pick up the user PATH. |
| Done | Headless error paths | Treat a nonzero exit as failure even when stdout is empty. |
| Blocked on owner | Live Tirion success and file write | Select a provider below. Then repeat the non-TTY file test in the smoke report. |
| Done | Omega CLI, setup discovery and scratch init | Keep the echo starter outside the submission repository. |
| Blocked on owner | Omega live model | Confirm the intended provider and budget locally. The detected environment variable is insufficient evidence of a working model. |
| Done | Cookbook 39 kill and recovery | Keep the scratch evidence separate from competition evidence. |
| Done | Recipes 41 and 52 | The schedule was reviewed and the stand-in CLI reviewer ran. Test real Tirion delegation after connection. |
| Failed | Generated starter's isolated shell readiness | Windows lacked local network isolation and Docker did not answer. Start Docker Desktop with a working Linux engine and repeat init in a new scratch directory before using that starter's shell tools. |
| Done | Existing public repository and local configuration | Use the ignored local `.env`. Keep the tracked example empty. |
| Blocked on owner | Registration, SonarQube import, credentials and optional star | Complete the steps below. Validate the main-branch gate once real code exists. |

## Owner checklist

1. **Registration.** Open [Night Shift](https://www.wemakedevs.org/hackathons/nightshift) and verify that every participant is registered. Complete registration if needed.
2. **Model choice.** In a new PowerShell, move from the repository root to the scratch folder with `Set-Location ..\smoke`. Run `tirion`. On first launch choose a provider and model, or use `/setup` in Tirion to reopen setup. Complete any sign-in personally. Exit Tirion and run `omega setup` in the terminal. Verify its reported provider matches your choice. A Tirion subscription sign-in does not establish an Omega connection.
   - For a keyless local route, start Ollama, run `ollama list`, and pick an installed coding model. In Tirion choose **Ollama → No authentication → model**. In PowerShell run `omega setup --provider ollama`. A setup success alone does not prove a live model call. See [local model instructions](https://www.tirioncode.com/docs/local-models/).
   - For a hosted provider, choose the intended [Tirion provider](https://www.tirioncode.com/docs/providers/). For an API key, keep it only in the local `.env` and select environment-based authentication. The template includes the optional OpenAI name because Omega detected it. For another provider use its documented name. An ignored file alone does not export variables. For OpenAI, open a fresh PowerShell from the repository root. Put the key on a single unquoted line in the local file, then use this snippet to load just that variable into the current process. Close the shell after setup. Skip this for local or subscription-based authentication.

```powershell
$entry = Get-Content -LiteralPath .env | Where-Object { $_ -match '^OPENAI_API_KEY=\S+$' }
if (@($entry).Count -ne 1) { throw 'Expected one populated OPENAI_API_KEY entry' }
$env:OPENAI_API_KEY = $entry.Substring('OPENAI_API_KEY='.Length)
Remove-Variable entry
Set-Location ..\smoke
tirion
# After exiting Tirion, check Omega in this same shell.
omega setup
```

3. **SonarQube Cloud.** [Sign up with GitHub](https://www.sonarsource.com/products/sonarqube/cloud/signup-free/). Choose the data region carefully before creating the organization. Treat that selection as permanent. Choose the free public-project option, grant the GitHub integration access to Night-Crew and use **+ → Analyze new project** to import `kittu181707/Night-Crew`. Copy the actual organization and project keys into the placeholders in `sonar-project.properties`. Enable the US region line only for a US organization. Put the project key in local `SONAR_PROJECT_KEY` too. [GitHub import instructions](https://docs.sonarsource.com/sonarqube-cloud/getting-started/github).
4. **Sonar token.** In the [account security page](https://docs.sonarsource.com/sonarqube-cloud/managing-your-account/managing-tokens), use **My Account → Security** to generate a token with an expiry. Put it in local `SONAR_TOKEN` only. Keep tokens out of the scanner properties and screenshots.
5. **GitHub token.** Wait until the maintenance fork exists. In [fine-grained token settings](https://github.com/settings/personal-access-tokens/new), set an expiry, select the fork owner and **Only select repositories**, then select only that fork. Grant **Contents** and **Pull requests** read and write for branch creation, PRs and merging. Leave unrelated permissions off. Put the result in local `GITHUB_TOKEN`. [GitHub permission reference](https://docs.github.com/en/rest/pulls/pulls).
6. **Optional draw.** Open [Future AGI Omega](https://github.com/future-agi/omega) and select **Star** before the submission deadline.

Never paste keys into chat or include the local file in Git. Report only the chosen model route and whether setup completed.
