param(
    [string]$TaskName = "agent-fleet-daemon"
)

$ErrorActionPreference = "Stop"

$daemonEntry = (Resolve-Path (Join-Path $PSScriptRoot "..\packages\daemon\src\main.ts")).Path
$nodePath = (Get-Command node).Source
if ($daemonEntry.Contains("'") -or $nodePath.Contains("'")) {
    throw "Paths containing a single quote are not supported: $nodePath, $daemonEntry"
}

$currentUser = "$env:USERDOMAIN\$env:USERNAME"
$hiddenDaemonCommand = "-NoProfile -NonInteractive -WindowStyle Hidden -Command `"& '$nodePath' '$daemonEntry'`""

$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $hiddenDaemonCommand
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
$principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -MultipleInstances IgnoreNew

Register-ScheduledTask `
    -TaskName $TaskName `
    -Description "Starts the agent-fleet daemon when $currentUser logs on" `
    -Action $action `
    -Trigger $trigger `
    -Principal $principal `
    -Settings $settings | Out-Null

Write-Output "Registered scheduled task '$TaskName' for $currentUser running $daemonEntry"
