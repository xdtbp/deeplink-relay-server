#requires -version 5.1
# 安装/卸载「中继看门狗」计划任务：登录时启动 + 每 N 分钟检查一次。
# 只会在 8443（或 .env 里的端口）没有监听时拉起服务；不依赖 NSSM。
#
# 用法（普通用户即可）：
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-watchdog.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-watchdog.ps1 -Status
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-watchdog.ps1 -Remove
param(
  [int]$IntervalMinutes = 2,
  [switch]$Remove,
  [switch]$Status
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$TaskName = 'DeeplinkRelayWatchdog'
$StartScript = Join-Path $Root 'scripts\start-hidden.ps1'

try {
  $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
} catch {
  $existing = $null
}

if ($Status) {
  if ($existing) {
    $info = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue
    Write-Output ("installed: {0} state={1} last={2} next={3}" -f $TaskName, $existing.State, $info.LastRunTime, $info.NextRunTime)
  } else {
    Write-Output 'not installed'
  }
  exit 0
}

if ($Remove) {
  if ($existing) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Output ("removed: " + $TaskName)
  } else {
    Write-Output 'not installed'
  }
  exit 0
}

if (-not (Test-Path -LiteralPath $StartScript)) {
  throw "missing scripts\start-hidden.ps1: $StartScript"
}
if ($IntervalMinutes -lt 1 -or $IntervalMinutes -gt 60) { throw 'IntervalMinutes must be 1..60' }

$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$action = New-ScheduledTaskAction -Execute $powershell -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}"' -f $StartScript) -WorkingDirectory $Root
$logon = New-ScheduledTaskTrigger -AtLogOn
$repeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
  -RepetitionInterval (New-TimeSpan -Minutes $IntervalMinutes) `
  -RepetitionDuration (New-TimeSpan -Days 3650)
$principal = New-ScheduledTaskPrincipal -UserId ("{0}\{1}" -f $env:USERDOMAIN, $env:USERNAME) -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($logon, $repeat) -Principal $principal -Settings $settings -Force | Out-Null
Write-Output ("installed: {0} every {1} min -> {2}" -f $TaskName, $IntervalMinutes, $StartScript)
Write-Output '卸载：scripts\install-watchdog.ps1 -Remove'
