# Read-only snapshot. Check the physical charger and lid separately.
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath "$PSScriptRoot/.."
$battery = Get-CimInstance -Namespace root/WMI -ClassName BatteryStatus -ErrorAction SilentlyContinue
$update = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings' -ErrorAction SilentlyContinue
$power = @(powercfg /query SCHEME_CURRENT SUB_SLEEP STANDBYIDLE)
$timeouts = @($power | Select-String -Pattern '0x[0-9a-fA-F]{8}\s*$' | Select-Object -Last 2)
$engine = docker info --format '{{.ServerVersion}}' 2>$null
if ($LASTEXITCODE -ne 0) { $engine = $null }
$route = node --env-file-if-exists=.env --input-type=module -e "import {workerConfig} from './scripts/worker.js'; import process from 'node:process'; console.log(JSON.stringify(workerConfig(process.env).route))" | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$route.mode) { throw 'Build and check worker configuration first' }
$worker = Get-ChildItem -Path 'runs/trial-*/result.json' | ForEach-Object {
    Get-Content -LiteralPath $_.FullName -Raw | ConvertFrom-Json
} | Where-Object {
    $_.probe -like 'Tirion --prompt*' -and $_.route.mode -ceq $route.mode -and $_.route.model -ceq $route.model
} | Sort-Object at -Descending | Select-Object -First 1
$now = [DateTimeOffset]::Now
$recent = $false
if ($worker.at) {
    $age = ($now - [DateTimeOffset]$worker.at).TotalMinutes
    $recent = $worker.valid -and $age -ge 0 -and $age -lt 60
}
[pscustomobject]@{
    observed = $now.ToString('o')
    acOnline = if ($battery) { @($battery | Where-Object { $_.PowerOnline -ne $true }).Count -eq 0 }
    sleepSecondsAC = if ($timeouts.Count -eq 2) { [Convert]::ToInt32($timeouts[0].Matches.Value.Trim(),16) }
    sleepSecondsBattery = if ($timeouts.Count -eq 2) { [Convert]::ToInt32($timeouts[1].Matches.Value.Trim(),16) }
    activeHoursStart = $update.ActiveHoursStart
    activeHoursEnd = $update.ActiveHoursEnd
    updatesPausedUntil = $update.PauseUpdatesExpiryTime
    rebootPending = (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired')
    dockerEngine = $engine
    drive = (Get-Location).Drive.Name
    freeGiB = [Math]::Round((Get-Location).Drive.Free / 1GB, 1)
    configuredRoute = $route.mode
    latestProbe = $worker.runId
    headlessPassedWithinHour = $recent
} | ConvertTo-Json
