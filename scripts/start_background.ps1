param([switch]$KeepAlive, [switch]$WithHud)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$url = 'http://127.0.0.1:4173'

function Ensure-HudStarted {
    if (-not $WithHud) { return }
    $hudScript = Join-Path $PSScriptRoot 'hud_overlay.ps1'
    if (-not (Test-Path -LiteralPath $hudScript)) { return }
    $existing = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -match '-File\s+["'']?[^"'']*hud_overlay\.ps1' }
    if (-not $existing) {
        $data = Join-Path $projectRoot 'data'
        New-Item -ItemType Directory -Path $data -Force | Out-Null
        Start-Process powershell.exe -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -STA -File "{0}"' -f $hudScript) -WindowStyle Hidden -RedirectStandardError (Join-Path $data 'hud-launch-err.log') | Out-Null
    }
}

function Test-Monitor {
    try {
        $health = Invoke-RestMethod -Uri "$url/api/health" -TimeoutSec 1 -ErrorAction Stop
        return $health.app -eq 'antigravity-quota-auditor' -and $health.version -eq 3
    } catch {
        return $false
    }
}

if (Test-Monitor) {
    Ensure-HudStarted
    return
}

$listener = Get-NetTCPConnection -LocalPort 4173 -State Listen -ErrorAction SilentlyContinue
if ($listener -and -not (Test-Monitor)) { throw 'Port 4173 is already used by a different service.' }
if ($listener) { return }

function Resolve-Node24 {
    $candidates = @()
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($cmd) { $candidates += $cmd.Source }
    $candidates += @(
        (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
        (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe'),
        (Join-Path $env:LocalAppData 'Programs\nodejs\node.exe')
    )
    foreach ($exe in ($candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -Unique)) {
        try {
            $ver = (& $exe -v 2>$null).Trim()
            if ($ver -match '^v(\d+)\.' -and [int]$Matches[1] -ge 24) {
                return $exe
            }
        } catch {}
    }
    throw 'Node.js >= 24 is required (for built-in node:sqlite). Please install Node.js 24+ from https://nodejs.org/'
}

$node = Resolve-Node24
$entry = Join-Path $projectRoot 'src\server.mjs'
$data = Join-Path $projectRoot 'data'
New-Item -ItemType Directory -Path $data -Force | Out-Null
$process = Start-Process -FilePath $node -ArgumentList ('"{0}"' -f $entry) -WorkingDirectory $projectRoot -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $data 'monitor.log') -RedirectStandardError (Join-Path $data 'monitor-errors.log') -PassThru

for ($attempt = 0; $attempt -lt 25; $attempt++) {
    if (Test-Monitor) {
        Ensure-HudStarted
        if ($KeepAlive) {
            $process.WaitForExit()
            exit $process.ExitCode
        }
        return
    }
    if ($process.HasExited) { break }
    Start-Sleep -Milliseconds 150
}
throw 'Antigravity quota monitor could not start. Check data\monitor-errors.log.'
