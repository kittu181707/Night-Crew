# Leave the fresh checkout and its evidence for inspection.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$source = (Resolve-Path -LiteralPath "$PSScriptRoot/..").Path
$revision = git -C $source rev-parse HEAD
$origin = git -C $source remote get-url origin
$path = Join-Path ([IO.Path]::GetTempPath()) ('nightcrew-clone-' + [guid]::NewGuid())
git clone --quiet --depth 1 --branch main -- $origin $path
Push-Location -LiteralPath $path
try {
    if ((git rev-parse HEAD) -ne $revision) { throw 'Remote main and local HEAD differ' }
    if (Test-Path -LiteralPath .env) { throw 'Unexpected environment file' }
    npm ci --ignore-scripts --no-audit --no-fund
    npm run check
    npm run dry-run
    Write-Output "Verified $revision in $path"
} finally {
    Pop-Location
}
