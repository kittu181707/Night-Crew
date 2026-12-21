# Read-only verification of the checked-out Night Crew release.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Set-Location -LiteralPath "$PSScriptRoot/.."
$repo = 'kittu181707/Night-Crew'
$sha = git rev-parse HEAD
function Assert-ReleaseHead {
    $remote = gh api "repos/$repo/commits/main" --jq .sha
    if ($remote -cne $sha -or (git rev-parse HEAD) -cne $sha -or (git status --porcelain)) {
        throw 'Expected a clean checkout at current main'
    }
}
Assert-ReleaseHead
$runs = gh run list --repo $repo --branch main --event push --commit $sha --json headSha,name,url,status,conclusion | ConvertFrom-Json
$ci = $runs | Where-Object { $_.name -eq 'CI' -and $_.headSha -ceq $sha } | Select-Object -First 1
if ($ci.status -ne 'completed' -or $ci.conclusion -ne 'success') { throw "CI pending, failed or missing for $sha" }
$api = 'https://sonarcloud.io/api'
$latest = (Invoke-RestMethod "$api/project_analyses/search?project=kittu181707_Night-Crew&branch=main&ps=1").analyses[0]
if ($latest.revision -cne $sha -or !$latest.key) { throw "No current main analysis for $sha" }
$gate = (Invoke-RestMethod "$api/qualitygates/project_status?analysisId=$($latest.key)").projectStatus
Assert-ReleaseHead
[pscustomobject]@{
    revision = $sha
    actions = $ci.url
    conclusion = $ci.conclusion
    analysis = $latest.key
    gate = $gate.status
    conditions = $gate.conditions | Select-Object metricKey,status,actualValue,errorThreshold
} | ConvertTo-Json -Depth 4
if ($gate.status -ne 'OK') { throw 'Release gate did not pass' }
