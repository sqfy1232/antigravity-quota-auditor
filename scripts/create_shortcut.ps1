$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$openScript = Join-Path $projectRoot 'scripts\open_app.ps1'
$desktopDir = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktopDir '反重力额度监控.lnk'

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = 'powershell.exe'
$shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$openScript`""
$shortcut.WorkingDirectory = $projectRoot
$shortcut.Description = '打开 Antigravity 三池额度监控台'

$edgeIcon = "$env:ProgramFiles(x86)\Microsoft\Edge\Application\msedge.exe"
if (Test-Path $edgeIcon) {
  $shortcut.IconLocation = "$edgeIcon,0"
}
$shortcut.Save()
Write-Output "Created Desktop shortcut: $shortcutPath"
