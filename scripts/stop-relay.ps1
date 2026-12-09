$ErrorActionPreference = 'SilentlyContinue'
$Root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $Root 'data\logs'
$null = New-Item -ItemType Directory -Force -Path $logDir
$logFile = Join-Path $logDir 'stop-relay.log'
$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'

$stopped = New-Object System.Collections.Generic.List[int]

function Stop-RelayProcess([int] $targetPid) {
  if ($targetPid -le 0) { return }
  if ($stopped.Contains($targetPid)) { return }
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $targetPid" -ErrorAction SilentlyContinue
  if (-not $proc) { return }
  $cmd = [string]$proc.CommandLine
  if ($cmd -notmatch 'src[\\/]server\.mjs') { return }
  Stop-Process -Id $targetPid -Force -ErrorAction SilentlyContinue
  $stopped.Add($targetPid) | Out-Null
}

$pidFile = Join-Path $Root 'data\relay.pid'
if (Test-Path -LiteralPath $pidFile) {
  $pidText = (Get-Content -LiteralPath $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
  $targetPid = 0
  if ([int]::TryParse($pidText, [ref]$targetPid)) { Stop-RelayProcess $targetPid }
  Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
}

$port = 8443
$envFile = Join-Path $Root '.env'
if (Test-Path -LiteralPath $envFile) {
  foreach ($line in Get-Content -LiteralPath $envFile -Encoding UTF8) {
    if ($line -match '^\s*RELAY_PORT\s*=\s*(\d+)\s*$') { $port = [int]$Matches[1] }
  }
}
$parsedPort = 0
if ($env:RELAY_PORT -and [int]::TryParse($env:RELAY_PORT, [ref]$parsedPort)) { $port = $parsedPort }

Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
  $owner = Get-CimInstance Win32_Process -Filter "ProcessId = $($_.OwningProcess)" -ErrorAction SilentlyContinue
  if ($owner -and $owner.Name -eq 'node.exe') { Stop-RelayProcess ([int]$owner.ProcessId) }
}

$rootMatch = [regex]::Escape($Root)
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue | ForEach-Object {
  $cmd = [string]$_.CommandLine
  if ($cmd -and $cmd -match 'src[\\/]server\.mjs' -and $cmd -match $rootMatch) {
    Stop-RelayProcess ([int]$_.ProcessId)
  }
}

$line = if ($stopped.Count) { "stopped pid=" + ($stopped -join ',') + " port=$port" } else { "stopped none port=$port" }
Add-Content -LiteralPath $logFile -Value "[$stamp] $line" -Encoding UTF8
exit 0
