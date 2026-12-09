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

# 端口：.env 里的 RELAY_PORT > 环境变量 RELAY_PORT > 8443
$port = 8443
$envFile = Join-Path $Root '.env'
if (Test-Path -LiteralPath $envFile) {
  foreach ($line in Get-Content -LiteralPath $envFile -Encoding UTF8) {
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

# Node 查找顺序：包内 node\bin\node.exe（可运行版自带）-> PATH -> 常见安装目录
$node = $null
$bundledNode = Join-Path $Root 'node\bin\node.exe'
if (Test-Path -LiteralPath $bundledNode) { $node = $bundledNode }
if (-not $node) {
  try { $node = (Get-Command node -ErrorAction Stop).Source } catch { $node = $null }
}
if (-not $node -and $env:ProgramFiles) {
  $candidate = Join-Path $env:ProgramFiles 'nodejs\node.exe'
  if (Test-Path -LiteralPath $candidate) { $node = $candidate }
}
if (-not $node -and ${env:ProgramFiles(x86)}) {
  $candidate = Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe'
  if (Test-Path -LiteralPath $candidate) { $node = $candidate }
}
if (-not $node -and $env:LOCALAPPDATA) {
  $candidate = Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe'
  if (Test-Path -LiteralPath $candidate) { $node = $candidate }
}
if (-not $node) {
  Write-Log 'error: node.exe not found (bundled node\bin\node.exe missing, node not in PATH)'
  exit 1
}

# 用 cmd.exe 的 /c 直接把 node 启动到后台，并把 stdout/stderr 重定向到 data\logs。
# 不用 Start-Process 的原因：PowerShell 5.1 的 Start-Process 在环境变量存在仅大小写
# 不同的重复键（NO_PROXY/no_proxy 等）时会直接抛异常；用 .NET Process + cmd 参数则
# 不受影响，而且参数走 Unicode 命令行，安装目录含中文（如 E:\中继）也没问题。
$outLog = Join-Path $logDir 'server.out.log'
$errLog = Join-Path $logDir 'server.err.log'
$serverArgs = ''
if (Test-Path -LiteralPath $envFile) { $serverArgs = '--env-file=.env ' }
$serverArgs += 'src\server.mjs'
$inner = '"' + $node + '" ' + $serverArgs + ' 1>"' + $outLog + '" 2>"' + $errLog + '"'
$cmdArgs = '/d /s /c "' + $inner + '"'
$comspec = $env:ComSpec
if (-not $comspec) { $comspec = 'cmd.exe' }

$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $comspec
$psi.Arguments = $cmdArgs
$psi.WorkingDirectory = $Root
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$wrapper = New-Object System.Diagnostics.Process
$wrapper.StartInfo = $psi
$null = $wrapper.Start()
Write-Log ("spawn cmd=$comspec args=" + $cmdArgs)

# 等端口起来后记录真正在监听的 node 进程号；起不来时退回记录 wrapper 进程号，
# 关闭时 stop-relay.ps1 仍会按端口兜底查找。
$serverPid = 0
$deadline = (Get-Date).AddSeconds(20)
while ((Get-Date) -lt $deadline) {
  $ready = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($ready) { $serverPid = [int]$ready.OwningProcess; break }
  if ($wrapper.HasExited) { break }
  Start-Sleep -Milliseconds 250
}
if ($serverPid -le 0) { $serverPid = $wrapper.Id }
$pidFile = Join-Path $Root 'data\relay.pid'
Set-Content -LiteralPath $pidFile -Value $serverPid -Encoding ASCII
if ($serverPid -eq $wrapper.Id) {
  Write-Log "started (wrapper pid=$serverPid, server pid unknown) port=$port node=$node"
} else {
  Write-Log "started pid=$serverPid port=$port node=$node"
}
exit 0
