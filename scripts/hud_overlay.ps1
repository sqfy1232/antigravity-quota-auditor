param(
    [string]$ApiUrl = 'http://127.0.0.1:4173/api/hud',
    [switch]$DebugVisible
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$dataDir = Join-Path $projectRoot 'data'
$hudErrorLog = Join-Path $dataDir 'hud-errors.log'

trap {
    try {
        if (-not (Test-Path -LiteralPath $dataDir)) { New-Item -ItemType Directory -Path $dataDir -Force | Out-Null }
        "[{0}] TRAP: {1}" -f (Get-Date -Format o), ($_ | Out-String) | Add-Content -LiteralPath $hudErrorLog -Encoding UTF8
    } catch {}
    break
}

# Single-instance guard
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\AntigravityQuotaHudOverlay', [ref]$createdNew)
if (-not $createdNew) {
    exit 0
}

Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName System.Net.Http

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class Win32Hud {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("dwmapi.dll")]
    public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern int GetWindowLong(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool SetProcessDPIAware();

    public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    public const int GWL_EXSTYLE = -20;
    public const int WS_EX_NOACTIVATE = 0x08000000;
    public const int WS_EX_TOOLWINDOW = 0x00000080;

    public static RECT GetVisibleRect(IntPtr hwnd) {
        RECT r;
        int hr = DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT)));
        if (hr != 0) {
            GetWindowRect(hwnd, out r);
        }
        return r;
    }
}
"@

try { [void][Win32Hud]::SetProcessDPIAware() } catch {}

$defaultOffsetRight = 185.0
$prefsPath = Join-Path $dataDir 'hud_prefs.json'
$openAppScript = Join-Path $PSScriptRoot 'open_app.ps1'
$defaultOffsetTop = 5.0
$prefs = [PSCustomObject]@{
    offsetRight = $defaultOffsetRight
    offsetTop   = $defaultOffsetTop
}
if (Test-Path -LiteralPath $prefsPath) {
    try {
        $loaded = Get-Content -LiteralPath $prefsPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($null -ne $loaded.offsetRight -and $null -ne $loaded.offsetTop) {
            $prefs.offsetRight = [double]$loaded.offsetRight
            $prefs.offsetTop = [double]$loaded.offsetTop
        }
    } catch {}
}

function Save-Prefs {
    try {
        if (-not (Test-Path -LiteralPath $dataDir)) {
            New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
        }
        $prefs | ConvertTo-Json | Set-Content -LiteralPath $prefsPath -Encoding UTF8
    } catch {}
}

[xml]$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Antigravity HUD"
        WindowStyle="None"
        AllowsTransparency="True"
        Background="Transparent"
        Topmost="True"
        ShowInTaskbar="False"
        ShowActivated="False"
        SizeToContent="WidthAndHeight"
        ResizeMode="NoResize">
    <Border x:Name="PillBorder"
            CornerRadius="10"
            Background="#F2FFFFFF"
            BorderBrush="#DDD5EA"
            BorderThickness="1"
            Padding="10,4"
            Margin="4"
            Cursor="Hand">
        <Border.Effect>
            <DropShadowEffect BlurRadius="8" ShadowDepth="1" Opacity="0.14" Color="#2C1D42"/>
        </Border.Effect>
        <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
            <Ellipse x:Name="StatusDot" Width="7" Height="7" Fill="#388066" Margin="0,0,6,0" VerticalAlignment="Center"/>
            <TextBlock x:Name="QuotaText" Text="—%" FontFamily="Segoe UI, Microsoft YaHei UI" FontSize="12" FontWeight="SemiBold" Foreground="#201B2A" VerticalAlignment="Center"/>
            <TextBlock x:Name="QuotaSubText" Text="" FontFamily="Segoe UI, Microsoft YaHei UI" FontSize="10.5" Foreground="#655D72" Margin="3,0,0,0" VerticalAlignment="Center"/>
            <Border Width="1" Height="11" Background="#E5DDF0" Margin="8,0" VerticalAlignment="Center"/>
            <TextBlock Text="◐" FontSize="11" Foreground="#6849A5" Margin="0,0,4,0" VerticalAlignment="Center"/>
            <TextBlock x:Name="ContextText" Text="—" FontFamily="Segoe UI, Microsoft YaHei UI" FontSize="12" FontWeight="SemiBold" Foreground="#201B2A" VerticalAlignment="Center"/>
            <Border Width="1" Height="11" Background="#E5DDF0" Margin="8,0" VerticalAlignment="Center"/>
            <TextBlock Text="✦" FontSize="11" Foreground="#7A5AF8" Margin="0,0,4,0" VerticalAlignment="Center"/>
            <TextBlock x:Name="SpeedText" Text="— tok/s" FontFamily="Segoe UI, Microsoft YaHei UI" FontSize="12" Foreground="#201B2A" VerticalAlignment="Center"/>
            <Border Width="1" Height="11" Background="#E5DDF0" Margin="8,0" VerticalAlignment="Center"/>
            <TextBlock Text="ılı" FontSize="11" Foreground="#7A5AF8" Margin="0,0,4,0" VerticalAlignment="Center"/>
            <TextBlock x:Name="UsageText" Text="—" FontFamily="Segoe UI, Microsoft YaHei UI" FontSize="12" Foreground="#201B2A" VerticalAlignment="Center"/>
        </StackPanel>
    </Border>
</Window>
"@

$reader = New-Object System.Xml.XmlNodeReader $xaml
$window = [Windows.Markup.XamlReader]::Load($reader)

$pillBorder = $window.FindName('PillBorder')
$statusDot = $window.FindName('StatusDot')
$quotaText = $window.FindName('QuotaText')
$quotaSubText = $window.FindName('QuotaSubText')
$contextText = $window.FindName('ContextText')
$speedText = $window.FindName('SpeedText')
$usageText = $window.FindName('UsageText')

# Context menu
$ctxMenu = New-Object System.Windows.Controls.ContextMenu
$miOpen = New-Object System.Windows.Controls.MenuItem
$miOpen.Header = '打开完整看板 (127.0.0.1:4173)'
$miOpen.Add_Click({
    if (Test-Path -LiteralPath $openAppScript) {
        Start-Process powershell.exe -ArgumentList "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$openAppScript`"" -WindowStyle Hidden
    } else {
        Start-Process 'http://127.0.0.1:4173'
    }
})
$miRefresh = New-Object System.Windows.Controls.MenuItem
$miRefresh.Header = '立即刷新额度'
$miRefresh.Add_Click({
    try {
        $refreshUrl = $ApiUrl -replace '/api/hud$', '/api/quota/refresh'
        $null = $httpClient.PostAsync($refreshUrl, [System.Net.Http.StringContent]::new(''))
        $script:lastFetchAt = [DateTime]::MinValue
    } catch {}
})
$miReset = New-Object System.Windows.Controls.MenuItem
$miReset.Header = '重置默认贴附位置'
$miReset.Add_Click({
    $prefs.offsetRight = $defaultOffsetRight
    $prefs.offsetTop = $defaultOffsetTop
    Save-Prefs
})
$miExit = New-Object System.Windows.Controls.MenuItem
$miExit.Header = '退出悬浮条'
$miExit.Add_Click({
    $window.Close()
})
[void]$ctxMenu.Items.Add($miOpen)
[void]$ctxMenu.Items.Add($miRefresh)
[void]$ctxMenu.Items.Add($miReset)
[void]$ctxMenu.Items.Add((New-Object System.Windows.Controls.Separator))
[void]$ctxMenu.Items.Add($miExit)
$pillBorder.ContextMenu = $ctxMenu

# Prevent stealing focus via WS_EX_NOACTIVATE + WS_EX_TOOLWINDOW
$window.Add_SourceInitialized({
    $hwnd = (New-Object System.Windows.Interop.WindowInteropHelper($window)).Handle
    $exStyle = [Win32Hud]::GetWindowLong($hwnd, [Win32Hud]::GWL_EXSTYLE)
    [void][Win32Hud]::SetWindowLong($hwnd, [Win32Hud]::GWL_EXSTYLE, $exStyle -bor [Win32Hud]::WS_EX_NOACTIVATE -bor [Win32Hud]::WS_EX_TOOLWINDOW)
})

function Format-CompactTokens([double]$val) {
    if ($val -ge 1e9) { return ('{0:0.##}B' -f ($val / 1e9)) }
    if ($val -ge 1e6) { return ('{0:0.#}M' -f ($val / 1e6)) }
    if ($val -ge 1e3) { return ('{0:0.#}K' -f ($val / 1e3)) }
    return ('{0:0}' -f $val)
}

function Format-Pct([double]$val) {
    if ($val -lt 0.01 -and $val -gt 0) { return '<0.01%' }
    if ([Math]::Abs($val - [Math]::Round($val)) -lt 0.05) { return ('{0:0}%' -f [Math]::Round($val)) }
    return ('{0:0.#}%' -f $val)
}

$script:dragState = @{
    dragging = $false
    moved = $false
    startMouse = $null
    startWinPos = $null
    lastTargetRect = $null
}

$pillBorder.Add_MouseLeftButtonDown({
    param($sender, $e)
    $script:dragState.dragging = $true
    $script:dragState.moved = $false
    $pt = $window.PointToScreen($e.GetPosition($window))
    $script:dragState.startMouse = $pt
    $script:dragState.startWinPos = [System.Windows.Point]::new($window.Left, $window.Top)
    $pillBorder.CaptureMouse() | Out-Null
})

$pillBorder.Add_MouseMove({
    param($sender, $e)
    if (-not $script:dragState.dragging) { return }
    $cur = $window.PointToScreen($e.GetPosition($window))
    $dpiX = 1.0; $dpiY = 1.0
    $src = [System.Windows.PresentationSource]::FromVisual($window)
    if ($src -and $src.CompositionTarget) {
        $dpiX = $src.CompositionTarget.TransformFromDevice.M11
        $dpiY = $src.CompositionTarget.TransformFromDevice.M22
    }
    $dx = ($cur.X - $script:dragState.startMouse.X) * $dpiX
    $dy = ($cur.Y - $script:dragState.startMouse.Y) * $dpiY
    if ([Math]::Abs($dx) -gt 4 -or [Math]::Abs($dy) -gt 4) {
        $script:dragState.moved = $true
    }
    if ($script:dragState.moved) {
        $window.Left = $script:dragState.startWinPos.X + $dx
        $window.Top = $script:dragState.startWinPos.Y + $dy
    }
})

$pillBorder.Add_MouseLeftButtonUp({
    param($sender, $e)
    if (-not $script:dragState.dragging) { return }
    $script:dragState.dragging = $false
    $pillBorder.ReleaseMouseCapture()
    if ($script:dragState.moved -and $script:dragState.lastTargetRect) {
        $tr = $script:dragState.lastTargetRect
        $prefs.offsetRight = [Math]::Max(20.0, $tr.Right - ($window.Left + $window.ActualWidth))
        $prefs.offsetTop = $window.Top - $tr.Top
        Save-Prefs
    } elseif (-not $script:dragState.moved) {
        if (Test-Path -LiteralPath $openAppScript) {
            Start-Process powershell.exe -ArgumentList "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$openAppScript`"" -WindowStyle Hidden
        } else {
            Start-Process 'http://127.0.0.1:4173'
        }
    }
})

$httpClient = New-Object System.Net.Http.HttpClient
$httpClient.Timeout = [TimeSpan]::FromMilliseconds(2500)
$script:pendingFetch = $null
$script:lastHudPayload = $null
$script:lastFetchAt = [DateTime]::MinValue
$script:lastAntigravityHwnd = [IntPtr]::Zero
$script:lastCheckedFgHwnd = [IntPtr]::Zero
$script:lastCheckedFgIsAg = $false

function Update-HudText($data) {
    if (-not $data) { return }
    $st = $data.status
    if ($st -and $st.quota -eq 'connected') {
        $statusDot.Fill = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromRgb(0x38, 0x80, 0x66))
    } elseif ($st -and ($st.quota -eq 'offline' -or $st.quota -eq 'error')) {
        $statusDot.Fill = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromRgb(0x9C, 0x64, 0x39))
    } else {
        $statusDot.Fill = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromRgb(0x9E, 0x8C, 0xB0))
    }

    $gemini = $data.pools | Where-Object { $_.id -eq 'gemini' } | Select-Object -First 1
    $quotaVal = $null
    $quotaLabel = '7天'
    if ($gemini -and $gemini.quota) {
        if ($null -ne $gemini.quota.short_remaining -and -not $gemini.shortExpired -and ($null -eq $gemini.quota.weekly_remaining -or $gemini.quota.short_remaining -lt $gemini.quota.weekly_remaining)) {
            $quotaVal = [double]$gemini.quota.short_remaining
            $quotaLabel = '5h'
        } elseif ($null -ne $gemini.quota.weekly_remaining -and -not $gemini.weeklyExpired) {
            $quotaVal = [double]$gemini.quota.weekly_remaining
            $quotaLabel = '7天'
        } elseif ($null -ne $gemini.quota.weekly_remaining) {
            $quotaVal = [double]$gemini.quota.weekly_remaining
            $quotaLabel = '快照'
        }
    }
    if ($null -ne $quotaVal) {
        $quotaText.Text = Format-Pct $quotaVal
        $quotaSubText.Text = $quotaLabel
    } else {
        $quotaText.Text = '—%'
        $quotaSubText.Text = ''
    }

    $sess = $data.session
    if ($sess -and $null -ne $sess.contextPct) {
        $pct = [double]$sess.contextPct
        $contextText.Text = Format-Pct $pct
        if ($pct -ge 90) {
            $contextText.Foreground = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromRgb(0x96, 0x3D, 0x34))
        } elseif ($pct -ge 75) {
            $contextText.Foreground = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromRgb(0x9C, 0x64, 0x39))
        } else {
            $contextText.Foreground = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromRgb(0x20, 0x1B, 0x2A))
        }
    } else {
        $contextText.Text = '—%'
        $contextText.Foreground = [System.Windows.Media.SolidColorBrush]::new([System.Windows.Media.Color]::FromRgb(0x20, 0x1B, 0x2A))
    }

    $tpsVal = $null
    if ($sess) {
        if ($null -ne $sess.streamingTps) { $tpsVal = [double]$sess.streamingTps }
        elseif ($null -ne $sess.tps) { $tpsVal = [double]$sess.tps }
    }
    if ($null -ne $tpsVal) {
        $speedText.Text = ('{0:0.#} tok/s' -f $tpsVal)
    } else {
        $speedText.Text = '— tok/s'
    }

    if ($data.usage -and $null -ne $data.usage.totalTokens -and [double]$data.usage.totalTokens -gt 0) {
        $usageText.Text = Format-CompactTokens ([double]$data.usage.totalTokens)
    } elseif ($sess -and $null -ne $sess.sessionTokens) {
        $usageText.Text = Format-CompactTokens ([double]$sess.sessionTokens)
    } else {
        $usageText.Text = '—'
    }

    # Build tooltip
    $tipLines = New-Object System.Collections.Generic.List[string]
    if ($sess) {
        $m = if ($sess.modelLabel) { $sess.modelLabel } else { $sess.model }
        $ctxStr = if ($null -ne $sess.contextUsed) {
            "{0} / {1} ({2})" -f (Format-CompactTokens $sess.contextUsed), $(if ($sess.contextLimit) { Format-CompactTokens $sess.contextLimit } else { '?' }), (Format-Pct $sess.contextPct)
        } else { '—' }
        $tipLines.Add("当前会话 ($m)")
        $tipLines.Add("上下文: $ctxStr")
        if ($null -ne $sess.ttftSec -or $null -ne $sess.streamingSec) {
            $tipLines.Add("首字: $($sess.ttftSec)s · 生成: $($sess.streamingSec)s")
        }
        if ($null -ne $sess.sessionTokens) {
            $tipLines.Add("本会话累计: $(Format-CompactTokens $sess.sessionTokens)")
        }
    }
    if ($data.usage) {
        $tipLines.Add("本周累计: $(Format-CompactTokens ([double]$data.usage.weekTokens)) · 总计: $(Format-CompactTokens ([double]$data.usage.totalTokens))")
    }
    foreach ($p in $data.pools) {
        if ($p.quota) {
            $w = if ($null -ne $p.quota.weekly_remaining) { Format-Pct ([double]$p.quota.weekly_remaining) } else { '—' }
            $s = if ($null -ne $p.quota.short_remaining) { " · 5h $($(Format-Pct ([double]$p.quota.short_remaining)))" } else { '' }
            $tipLines.Add("$($p.name): 周余 $w$s")
        }
    }
    $tipLines.Add('左键点击打开完整看板 · 拖动调整位置 · 右键菜单')
    $pillBorder.ToolTip = ($tipLines -join "`n")
}

function Poll-HudAsync {
    if ($script:pendingFetch -and -not $script:pendingFetch.IsCompleted) { return }
    if ($script:pendingFetch -and $script:pendingFetch.IsCompleted) {
        try {
            if ($script:pendingFetch.Status -eq [System.Threading.Tasks.TaskStatus]::RanToCompletion) {
                $json = $script:pendingFetch.Result
                if ($json) {
                    $parsed = $json | ConvertFrom-Json
                    $script:lastHudPayload = $parsed
                    Update-HudText $parsed
                }
            }
        } catch {}
        $script:pendingFetch = $null
    }

    $now = [DateTime]::UtcNow
    $intervalSec = if ($window.Visibility -eq [System.Windows.Visibility]::Visible) { 2.0 } else { 5.0 }
    if (($now - $script:lastFetchAt).TotalSeconds -ge $intervalSec) {
        $script:lastFetchAt = $now
        $script:pendingFetch = $httpClient.GetStringAsync($ApiUrl)
    }
}

function Sync-WindowAnchor {
    $fg = [Win32Hud]::GetForegroundWindow()
    $selfHwnd = (New-Object System.Windows.Interop.WindowInteropHelper($window)).Handle
    $targetHwnd = [IntPtr]::Zero

    if ($fg -ne [IntPtr]::Zero) {
        if ($fg -eq $selfHwnd) {
            $targetHwnd = $script:lastAntigravityHwnd
        } elseif ($fg -eq $script:lastCheckedFgHwnd) {
            if ($script:lastCheckedFgIsAg) {
                $targetHwnd = $fg
                $script:lastAntigravityHwnd = $fg
            }
        } else {
            $script:lastCheckedFgHwnd = $fg
            $script:lastCheckedFgIsAg = $false
            [uint32]$fgPid = 0
            [void][Win32Hud]::GetWindowThreadProcessId($fg, [ref]$fgPid)
            if ($fgPid -gt 0) {
                try {
                    $proc = Get-Process -Id $fgPid -ErrorAction SilentlyContinue
                    if ($proc -and $proc.ProcessName -eq 'Antigravity') {
                        $script:lastCheckedFgIsAg = $true
                        $targetHwnd = $fg
                        $script:lastAntigravityHwnd = $fg
                    }
                } catch {}
            }
        }
    }

    if ($targetHwnd -eq [IntPtr]::Zero -and $DebugVisible) {
        $ag = Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1
        if ($ag) { $targetHwnd = $ag.MainWindowHandle }
    }

    if ($targetHwnd -eq [IntPtr]::Zero -or -not [Win32Hud]::IsWindowVisible($targetHwnd) -or [Win32Hud]::IsIconic($targetHwnd)) {
        if (-not $script:dragState.dragging -and $window.Visibility -ne [System.Windows.Visibility]::Hidden) {
            $window.Visibility = [System.Windows.Visibility]::Hidden
        }
        return
    }

    $rect = [Win32Hud]::GetVisibleRect($targetHwnd)
    $widthPx = $rect.Right - $rect.Left
    $heightPx = $rect.Bottom - $rect.Top
    if ($widthPx -lt 320 -or $heightPx -lt 160) {
        if (-not $script:dragState.dragging) {
            $window.Visibility = [System.Windows.Visibility]::Hidden
        }
        return
    }

    $dpiX = 1.0; $dpiY = 1.0
    $src = [System.Windows.PresentationSource]::FromVisual($window)
    if ($src -and $src.CompositionTarget) {
        $dpiX = $src.CompositionTarget.TransformFromDevice.M11
        $dpiY = $src.CompositionTarget.TransformFromDevice.M22
    }

    $logicalRect = [PSCustomObject]@{
        Left   = $rect.Left * $dpiX
        Top    = $rect.Top * $dpiY
        Right  = $rect.Right * $dpiX
        Bottom = $rect.Bottom * $dpiY
    }
    $script:dragState.lastTargetRect = $logicalRect

    if ($window.Visibility -ne [System.Windows.Visibility]::Visible) {
        $window.Visibility = [System.Windows.Visibility]::Visible
    }

    if (-not $script:dragState.dragging) {
        $hudW = if ($window.ActualWidth -gt 0) { $window.ActualWidth } else { 320.0 }
        $newLeft = $logicalRect.Right - $hudW - $prefs.offsetRight
        $newTop = $logicalRect.Top + $prefs.offsetTop
        if ($newLeft -lt $logicalRect.Left + 12) { $newLeft = $logicalRect.Left + 12 }
        if ([Math]::Abs($window.Left - $newLeft) -gt 0.5) { $window.Left = $newLeft }
        if ([Math]::Abs($window.Top - $newTop) -gt 0.5) { $window.Top = $newTop }
    }
}

$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(150)
$timer.Add_Tick({
    try {
        Sync-WindowAnchor
        Poll-HudAsync
    } catch {
        try {
            if (-not (Test-Path -LiteralPath $dataDir)) { New-Item -ItemType Directory -Path $dataDir -Force | Out-Null }
            "[{0}] {1}" -f (Get-Date -Format o), $_.Exception.Message | Add-Content -LiteralPath $hudErrorLog -Encoding UTF8
        } catch {}
    }
})

$window.Add_Loaded({
    $window.Visibility = [System.Windows.Visibility]::Hidden
    Sync-WindowAnchor
    Poll-HudAsync
    $timer.Start()
})

$window.Add_Closed({
    $timer.Stop()
    try { $httpClient.Dispose() } catch {}
    try { $mutex.ReleaseMutex(); $mutex.Dispose() } catch {}
    [System.Windows.Threading.Dispatcher]::ExitAllFrames()
})

$window.Show()
[System.Windows.Threading.Dispatcher]::Run()
