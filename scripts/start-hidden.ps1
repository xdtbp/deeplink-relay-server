$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$logDir = Join-Path $Root 'data\logs'
$null = New-Item -ItemType Directory -Force -Path $logDir
$logFile = Join-Path $logDir 'start-hidden.log'

function Write-Log([string] $line) {
  $stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
  Add-Content -LiteralPath $logFile -Value "[$stamp] $line" -Encoding UTF8
}

Write-Log "invoke root=$Root"
$port = 8443
$envFile = Join-Path $Root '.env'
if (Test-Path -LiteralPath $envFile) {
  foreach ($line in Get-Content -LiteralPath $envFile) {
    if ($line -match '^\s*RELAY_PORT\s*=\s*(\d+)\s*$') { $port = [int]$Matches[1] }
  }
}
$parsedPort = 0
if ($env:RELAY_PORT -and [int]::TryParse($env:RELAY_PORT, [ref]$parsedPort)) { $port = $parsedPort }

$listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($listener) {
  Write-Log "skip: port $port already listening (pid=$($listener.OwningProcess))"
  exit 0
}

$node = $null
try { $node = (Get-Command node -ErrorAction Stop).Source } catch { $node = $null }
if (-not $node) {
  $candidate = Join-Path $env:ProgramFiles 'nodejs\node.exe'
  if (Test-Path -LiteralPath $candidate) { $node = $candidate }
}
if (-not $node) {
  Write-Log 'error: node.exe not found'
  exit 1
}

$args = @()
if (Test-Path -LiteralPath $envFile) { $args += '--env-file=.env' }
$args += 'src\server.mjs'

$outLog = Join-Path $logDir 'server.out.log'
$errLog = Join-Path $logDir 'server.err.log'
$process = Start-Process -FilePath $node -ArgumentList $args -WorkingDirectory $Root -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru
$pidFile = Join-Path $Root 'data\relay.pid'
Set-Content -LiteralPath $pidFile -Value $process.Id -Encoding ASCII
Write-Log "started pid=$($process.Id) port=$port node=$node"
exit 0
