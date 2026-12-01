$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'start_background.ps1')
$hudScript = Join-Path $PSScriptRoot 'hud_overlay.ps1'

$existing = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -match '-File\s+["'']?[^"'']*hud_overlay\.ps1' }
if ($existing) { return }

Start-Process powershell.exe -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -STA -File "{0}"' -f $hudScript) -WindowStyle Hidden
