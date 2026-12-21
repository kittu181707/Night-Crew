param([Parameter(Mandatory=$true)][string]$StartAt)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Set-Location -LiteralPath "$PSScriptRoot/.."
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class NightCrewPower {
    [DllImport("kernel32.dll")]
    public static extern uint SetThreadExecutionState(uint state);
}
"@
if ((Get-CimInstance -ClassName Win32_Battery | Where-Object BatteryStatus -eq 1)) {
    throw 'Connect AC power before starting'
}
if ([NightCrewPower]::SetThreadExecutionState(2147483649) -eq 0) {
    throw 'Unable to request wakefulness'
}
try {
    node --env-file=.env scripts/nightly.js launch $StartAt
} finally {
    [void][NightCrewPower]::SetThreadExecutionState(2147483648)
}
