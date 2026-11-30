# Called by the installed-window fixture. Drive the shipped Settings UI, not a test bridge.
$index = Join-Path (Split-Path $env:MANIFEST) 'web\index.html'
$wallpaper = Join-Path $env:RUNNER_TEMP 'window-backdrop.bmp'
$startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'Pi Pocket.lnk'
$running = Join-Path $env:PI_POCKET_DIR 'launcher-running.json'
$personalize = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
$previousTransparency = (Get-ItemProperty -LiteralPath $personalize).EnableTransparency

Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class WindowMaterialFixture {
    [StructLayout(LayoutKind.Sequential)]
    struct Margins { public int Left, Right, Top, Bottom; }
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr CreateWindowEx(uint ex, string type, string title, uint style, int x, int y,
        int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr data);
    [DllImport("user32.dll")] public static extern bool DestroyWindow(IntPtr window);
    [DllImport("dwmapi.dll")] static extern int DwmExtendFrameIntoClientArea(IntPtr window, ref Margins value);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window, int index, ref int value, int size);

    // No WebView2, CSS tint, or GDI redirection surface. Only the OS draws the material in this control.
    public static IntPtr NativeControl(int x, int y, int width, int height) {
        return CreateWindowEx(0x00200000, "STATIC", "Windows native backdrop control", 0x00cf0000,
            x, y, width, height, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    }
    public static bool SetBackdrop(IntPtr window, int kind) {
        var glass = new Margins { Left = -1 };
        return DwmExtendFrameIntoClientArea(window, ref glass) == 0 && DwmSetWindowAttribute(window, 38, ref kind, 4) == 0;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Contrast {
        public uint Size, Flags;
        public IntPtr Scheme;
    }
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool SystemParametersInfo(uint action, uint size, ref Contrast value, uint flags);
    static Contrast Read() {
        var value = new Contrast { Size = (uint)Marshal.SizeOf(typeof(Contrast)) };
        if (!SystemParametersInfo(0x42, value.Size, ref value, 0)) {
            throw new InvalidOperationException("Could not read Windows High Contrast.");
        }
        return value;
    }
    public static bool Enabled() { return (Read().Flags & 1) != 0; }

    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Rect bounds, int size);
    // The window as drawn, without its invisible resize borders, in screen pixels: left top width height.
    public static int[] VisibleBounds(IntPtr window) {
        Rect r;
        if (DwmGetWindowAttribute(window, 9, out r, Marshal.SizeOf(typeof(Rect))) != 0) {
            throw new InvalidOperationException("Could not read the window bounds.");
        }
        return new[] { r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top };
    }
    public static void Set(bool enabled) {
        Contrast value = Read();
        value.Flags = enabled ? value.Flags | 1u : value.Flags & ~1u;
        if (!SystemParametersInfo(0x43, value.Size, ref value, 3)) {
            throw new InvalidOperationException("Could not change Windows High Contrast.");
        }
    }
}
'@

function Session-Window($app) {
    [NativeWindowFixture]::Windows($app.Id) | Where-Object { [NativeWindowFixture]::Title($_) -eq 'Pi Pocket' } | Select-Object -First 1
}

function Signed-In($app) {
    (Session-Window $app) -and (Test-Path $log) -and (Select-String -Quiet -SimpleMatch '/api/me answered 200.' $log)
}

function Focus-BackdropWindow($main) {
    [void][NativeWindowFixture]::SetForegroundWindow($main)
    if ([NativeWindowFixture]::GetForegroundWindow() -ne $main) {
        [NativeWindowFixture]::Click($main, 166, 158)
        Wait-For 'focus the window for the backdrop capture' { [NativeWindowFixture]::GetForegroundWindow() -eq $main }
    }
}

function Backdrop-Capture($name, $main, $kind) {
    Wait-For "apply DWM backdrop $kind" { [NativeWindowFixture]::Backdrop($main) -eq $kind }
    Focus-BackdropWindow $main
    Start-Sleep -Seconds 2
    Screenshot $name
}

function Capture-NativeControl($left, $top, $width, $height) {
    $control = [WindowMaterialFixture]::NativeControl($left, $top, $width, $height)
    if ($control -eq [IntPtr]::Zero) { throw 'Could not create the native backdrop control' }
    try {
        [void][NativeWindowFixture]::ShowWindow($control, 5)
        foreach ($material in @{ 'acrylic' = 3; 'mica' = 2 }.GetEnumerator()) {
            if (-not [WindowMaterialFixture]::SetBackdrop($control, $material.Value)) { throw 'DWM rejected the native backdrop control' }
            [System.Windows.Forms.Application]::DoEvents()
            Backdrop-Capture "native-control-$($material.Key)" $control $material.Value
        }
    } finally { [void][WindowMaterialFixture]::DestroyWindow($control) }
}

# Sample a screenshot of the window over the solid magenta wallpaper. See-through on: the magenta shows through the
# page ground (and, with a band, the top rows under the window buttons). Off: it shows nowhere, and the top rows are
# the same page ground as below them, not a separate title bar.
function Pixel-Check($name, $window, $expect, $band, $area = '0.1,0.9,0.4,0.85') {
    [void][NativeWindowFixture]::SetForegroundWindow($window)
    Wait-For "focus the window for $name" { [NativeWindowFixture]::GetForegroundWindow() -eq $window }
    Start-Sleep -Seconds 2
    Screenshot $name
    # The screenshot starts at the top left of the virtual screen.
    $screen = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $visible = [WindowMaterialFixture]::VisibleBounds($window)
    $bounds = @(($visible[0] - $screen.X), ($visible[1] - $screen.Y), $visible[2], $visible[3])
    node "$PSScriptRoot/window-evidence.mjs" see-through (Join-Path $out "$name.png") $expect @bounds $band right 150 $name $area |
        Tee-Object -FilePath (Join-Path $out 'pixel-assertions.txt') -Append | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "The pixel check $name failed." }
}

function Check-SeeThroughPixels($left, $top, $width, $height) {
    # DWM on the hosted runner draws Acrylic and Mica as a solid gray fallback, so the material cannot show the
    # desktop there. The test build's clear backdrop puts no material under the page: the magenta wallpaper shows
    # through exactly where Pi Pocket's page and its frame are see-through.
    $magenta = Join-Path $env:RUNNER_TEMP 'window-magenta.bmp'
    node "$PSScriptRoot/window-evidence.mjs" solid $magenta 255 0 255
    if ($LASTEXITCODE -ne 0 -or -not [NativeWindowFixture]::SystemParametersInfo(20, 0, $magenta, 3)) { throw 'Could not set the magenta wallpaper' }
    $env:PI_POCKET_WINDOW_BACKDROP = 'clear'
    try {
        $controls = Join-Path (Split-Path $env:MANIFEST) 'web\window-controls.js'
        foreach ($mode in @('light', 'dark')) {
            node "$PSScriptRoot/window-evidence.mjs" theme $index $mode
            if ($LASTEXITCODE -ne 0) { throw 'Could not select the pixel-check theme' }
            # Light uses a page from before the window handshake, as an older or live server sends: it never
            # calls ready(), and the window must still be seamless and see-through.
            node "$PSScriptRoot/window-evidence.mjs" older-page $controls $(if ($mode -eq 'light') { 'on' } else { 'off' })
            if ($LASTEXITCODE -ne 0 -and $mode -eq 'light') { throw 'Could not install the older page' }
            @{ schemaVersion = 1; windowPreferencesVersion = 2; preferences = @{
                home = @{ mode = 'local' }; window = @{ titleBar = 'seamless' }
                appearance = @{ transparent = $true; opacity = 40; material = 'acrylic' }
            } } | ConvertTo-Json -Depth 5 -Compress | Set-Content $preferences -Encoding utf8NoBOM
            if (Test-Path $log) { Move-Item -Force $log (Join-Path $env:RUNNER_TEMP "pixels-before-$mode.log") }
            [NativeWindowFixture]::MarkAction("start Pi Pocket for the $mode pixel check", [IntPtr]::Zero)
            $app = Start-Process -FilePath $appExe -PassThru
            $fixtureState.appId = $app.Id
            Wait-For 'open the real Pi Pocket page' { Signed-In $app }
            $main = Session-Window $app
            [void][NativeWindowFixture]::SetWindowPos($main, [IntPtr]::Zero, $left, $top, $width, $height, 0x14)
            if ([NativeWindowFixture]::FrameTop($main) -ge 20) { throw 'The window has a separate title bar' }
            # In the clear test mode DWM paints the frame color under the caption band, so only the opaque check
            # samples the top rows; a material shows there in normal use.
            $older = $(if ($mode -eq 'light') { 'older-page-' } else { '' })
            Pixel-Check "pixels-$older`see-through-$mode" $main on 0

            # Desktop Settings follows See-through and the Seamless title bar too. Sample its sidebar.
            $handle = Open-Settings $app $main
            if ([NativeWindowFixture]::FrameTop($handle) -ge 20) { throw 'Desktop Settings has a separate title bar' }
            Pixel-Check "pixels-settings-see-through-$mode" $handle on 0 '0.02,0.24,0.18,0.85'
            [NativeWindowFixture]::Click($handle, 75, 327) # Appearance
            [NativeWindowFixture]::Click($handle, 266, 253)
            Wait-For 'save See-through off' { Saved 'appearance' 'transparent' $false }
            Pixel-Check "pixels-settings-opaque-$mode" $handle off 0 '0.02,0.24,0.18,0.85'
            Close-Settings $app $handle
            Pixel-Check "pixels-$older`opaque-$mode" $main off 30

            if ($mode -eq 'dark') {
                # See-through does not need the Seamless title bar.
                $handle = Open-Settings $app $main
                [NativeWindowFixture]::Click($handle, 75, 290) # Window
                Settings-Select $handle 369 '{END}'
                Wait-For 'switch to a System title bar' { (Saved 'window' 'titleBar' 'system') -and [NativeWindowFixture]::FrameTop($main) -gt 20 }
                # Settings changes its own frame too: open it again, as a person would see it.
                Close-Settings $app $handle
                $handle = Open-Settings $app $main
                [NativeWindowFixture]::Click($handle, 75, 327)
                [NativeWindowFixture]::Click($handle, 266, 253)
                Wait-For 'save See-through on' { Saved 'appearance' 'transparent' $true }
                Close-Settings $app $handle
                Pixel-Check 'pixels-see-through-system-title-bar' $main on 0
            }
            Request-Quit
            Wait-For 'quit the pixel-check app' { $app.Refresh(); $app.HasExited }
        }
    } finally {
        Remove-Item Env:PI_POCKET_WINDOW_BACKDROP -ErrorAction SilentlyContinue
        [void][NativeWindowFixture]::SystemParametersInfo(20, 0, $wallpaper, 3)
    }
    # The Settings checks below start from the state that the window fixture left.
    @{ schemaVersion = 1; windowPreferencesVersion = 2; preferences = @{
        home = @{ mode = 'local' }; window = @{ titleBar = 'seamless' }
    } } | ConvertTo-Json -Depth 4 -Compress | Set-Content $preferences -Encoding utf8NoBOM
}

function Set-Transparency($value) {
    New-ItemProperty -LiteralPath $personalize -Name EnableTransparency -PropertyType DWord -Value $value -Force | Out-Null
    [NativeWindowFixture]::RefreshDesktopColors()
}

function Close-Settings($app, $handle) {
    Send-WindowKeys '{ESC}' $handle
    Wait-For 'return to Pi Pocket' { [NativeWindowFixture]::Windows($app.Id).Length -eq 1 }
}

function Check-OpaqueFallbacks($app, $main) {
    $handle = Open-Settings $app $main
    Settings-Press $handle 'Window'
    Settings-Select $handle 'Title bar' '{END}'
    Wait-For 'switch to a System title bar' { (Saved 'window' 'titleBar' 'system') -and [NativeWindowFixture]::FrameTop($main) -gt 20 }
    Close-Settings $app $handle
    # See-through keeps its material with the System title bar.
    Backdrop-Capture 'see-through-system-title-bar' $main 3
    $handle = Open-Settings $app $main
    Settings-Press $handle 'Window'
    Settings-Select $handle 'Title bar' '{HOME}'
    Wait-For 'restore Seamless' { (Saved 'window' 'titleBar' 'seamless') -and [NativeWindowFixture]::Backdrop($main) -eq 3 }
    Close-Settings $app $handle

    Focus-BackdropWindow $main
    Send-WindowKeys '{F11}' $main
    Backdrop-Capture 'fallback-full-screen' $main 1
    Send-WindowKeys '{F11}' $main
    Wait-For 'restore Acrylic when leaving full screen' { [NativeWindowFixture]::Backdrop($main) -eq 3 }

    # The existing window must react, without a new Settings write, resize or app restart.
    Set-Transparency 0
    Backdrop-Capture 'fallback-effects-disabled' $main 1
    Set-Transparency 1
    Wait-For 'restore Acrylic when effects return' { [NativeWindowFixture]::Backdrop($main) -eq 3 }
    try {
        [WindowMaterialFixture]::Set($true)
        Wait-For 'enable High Contrast in Windows' { [WindowMaterialFixture]::Enabled() }
        Backdrop-Capture 'fallback-high-contrast' $main 1
    } finally { [WindowMaterialFixture]::Set($false) }
    Wait-For 'restore Acrylic when normal contrast returns' { [NativeWindowFixture]::Backdrop($main) -eq 3 }
}

function Check-AlternateOrigin {
    $addressFile = Join-Path $env:RUNNER_TEMP 'window-origin-fixture.json'
    $script = Join-Path $PSScriptRoot 'window-evidence.mjs'
    $server = Start-Process -FilePath (Get-Command node).Source -ArgumentList ('"{0}" alternate-origin "{1}"' -f $script, $addressFile) -PassThru
    $remoteApp = $null
    try {
        Wait-For 'start the alternate-origin fixture' { Test-Path $addressFile }
        $address = Get-Content -Raw $addressFile | ConvertFrom-Json
        $state = Get-Content -Raw $preferences | ConvertFrom-Json
        $state.preferences.home.mode = 'remote'
        $state.preferences.home.remoteAddress = $address.remoteAddress
        $state.preferences.home.allowedOrigins = $address.allowedOrigins
        $state | ConvertTo-Json -Depth 20 -Compress | Set-Content $preferences -Encoding utf8NoBOM
        [NativeWindowFixture]::MarkAction('start Pi Pocket on the alternate origin', [IntPtr]::Zero)
        $remoteApp = Start-Process -FilePath $appExe -PassThru
        $fixtureState.appId = $remoteApp.Id
        Wait-For 'display the allowed sign-in origin in the installed app' { (Session-Window $remoteApp) -and (Test-Path "$addressFile.displayed") }
        Backdrop-Capture 'fallback-alternate-origin' (Session-Window $remoteApp) 1
    } catch {
        Record-WindowFailure $_.Exception.Message
        throw
    } finally {
        if ($remoteApp -and -not $remoteApp.HasExited) {
            Request-Quit
            Wait-For 'quit the alternate-origin app' { $remoteApp.Refresh(); $remoteApp.HasExited }
        }
        if (-not $server.HasExited) { Stop-Process -Id $server.Id }
    }
}

function Local-Ready {
    try {
        if (-not (Test-Path $running)) { return $false }
        $origin = [Uri]((Get-Content -Raw $running | ConvertFrom-Json).url)
        return $origin.IsLoopback -and (Invoke-RestMethod -Uri ([Uri]::new($origin, '/api/pocket/info')) -TimeoutSec 2).name -eq 'pi-pocket'
    } catch { return $false }
}

Copy-Item $index "$index.evidence-original"
$hadStartup = Test-Path $startup
if ($hadStartup) { Copy-Item $startup "$env:RUNNER_TEMP/window-startup-original.lnk" }
try {
    node "$PSScriptRoot/window-evidence.mjs" wallpaper $wallpaper
    if ($LASTEXITCODE -ne 0 -or -not [NativeWindowFixture]::SystemParametersInfo(20, 0, $wallpaper, 3)) { throw 'Could not set runner wallpaper' }
    Set-Transparency 1
    $transparency = Get-ItemPropertyValue -LiteralPath $personalize -Name EnableTransparency
    if ($transparency -ne 1 -or [WindowMaterialFixture]::Enabled()) { throw 'The runner did not enter the normal transparency-enabled state' }
    $os = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    $effects = "Windows $($os.CurrentBuildNumber).$($os.UBR) ($($os.EditionID)); Transparency effects: $transparency; High contrast: $([WindowMaterialFixture]::Enabled()); Remote Desktop: $([System.Windows.Forms.SystemInformation]::TerminalServerSession)"
    Write-Host $effects
    $effects | Set-Content (Join-Path $out 'material-environment.txt')
    # Keep the runner console and Explorer behind the wallpaper captures.
    (New-Object -ComObject Shell.Application).MinimizeAll()
    $work = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $left = $work.X + 48
    $top = $work.Y + 42
    $width = [Math]::Min($work.Width - 100, 1120)
    $height = [Math]::Min($work.Height - 95, 760)
    Capture-NativeControl $left $top $width $height
    Check-SeeThroughPixels $left $top $width $height
    foreach ($mode in @('light', 'dark')) {
        node "$PSScriptRoot/window-evidence.mjs" theme $index $mode
        if ($LASTEXITCODE -ne 0) { throw 'Could not select the screenshot theme' }
        if (Test-Path $log) { Move-Item -Force $log (Join-Path $env:RUNNER_TEMP "settings-before-$mode.log") }
        [NativeWindowFixture]::MarkAction("start Pi Pocket for $mode Settings evidence", [IntPtr]::Zero)
        $app = Start-Process -FilePath $appExe -PassThru
        $fixtureState.appId = $app.Id
        Wait-For 'open the real Pi Pocket page' { Signed-In $app }
        $main = Session-Window $app
        [void][NativeWindowFixture]::SetWindowPos($main, [IntPtr]::Zero, $left, $top, $width, $height, 0x14)
        if ($mode -eq 'light') {
            $handle = Open-Settings $app $main
            Settings-Press $handle 'Window'
            Settings-Toggle $handle 'Close to tray'
            Wait-For 'save Close to tray off' { Saved 'window' 'closeToTray' $false }
            Settings-Toggle $handle 'Close to tray'
            Wait-For 'save Close to tray on' { Saved 'window' 'closeToTray' $true }
            if ($hadStartup) {
                Settings-Toggle $handle 'Launch at login'
                Wait-For 'remove the pre-existing Startup shortcut' { -not (Test-Path $startup) }
            }
            Settings-Toggle $handle 'Launch at login'
            Wait-For 'register Launch at login with Windows' { Test-Path $startup }
            if ((New-Object -ComObject WScript.Shell).CreateShortcut($startup).Arguments -ne '--login') { throw 'Settings created the wrong Startup shortcut' }
            Settings-Toggle $handle 'Start hidden at login'
            Wait-For 'save Start hidden' { Saved 'window' 'startHidden' $true }

            Settings-Select $handle 'Title bar' '{END}'
            Wait-For 'apply System title bar' { (Saved 'window' 'titleBar' 'system') -and [NativeWindowFixture]::FrameTop($main) -gt 20 }
            Settings-Select $handle 'Title bar' '{HOME}'
            Wait-For 'apply Seamless title bar' { (Saved 'window' 'titleBar' 'seamless') -and [NativeWindowFixture]::FrameTop($main) -lt 20 }
            Settings-Select $handle 'Links to Pi Pocket pages' '{END}'
            Wait-For 'save browser link routing' { Saved 'window' 'links' 'browser' }
            Settings-Select $handle 'Links to Pi Pocket pages' '{HOME}'
            Wait-For 'save app link routing' { Saved 'window' 'links' 'app' }
            Settings-Toggle $handle 'Global show/hide shortcut'
            Wait-For 'register the global shortcut' { Saved 'window' 'shortcutEnabled' $true }
            Screenshot 'desktop-settings-window'

            Settings-Press $handle 'Appearance'
            Settings-Toggle $handle 'See-through background'
            Wait-For 'enable Acrylic' { (Saved 'appearance' 'transparent' $true) -and [NativeWindowFixture]::Backdrop($main) -eq 3 }
            Settings-Input $handle 'focus-field' 'Opacity (%)'
            Send-WindowKeys '^a28{TAB}' $handle
            Wait-For 'save opacity' { Saved 'appearance' 'opacity' 28 }
            Screenshot 'desktop-settings-appearance'
            Close-Settings $app $handle

            Send-WindowKeys '^+p' $main
            Wait-For 'hide Pi Pocket with the global shortcut' { [NativeWindowFixture]::Windows($app.Id).Length -eq 0 }
            Send-WindowKeys '^+p'
            Wait-For 'show Pi Pocket with the global shortcut' { [NativeWindowFixture]::Windows($app.Id).Length -eq 1 }
        }
        if ([NativeWindowFixture]::FrameTop($main) -ge 20) { throw 'The restored window does not use Seamless' }
        if ($mode -eq 'light') {
            $runtimePath = (Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe' AND ParentProcessId = $($app.Id)" |
                Select-Object -First 1).ExecutablePath
            if (-not $runtimePath) { $runtimePath = (Get-Process msedgewebview2 | Select-Object -First 1).Path }
            $runtime = "WebView2 Runtime: $((Get-Item -LiteralPath $runtimePath).VersionInfo.ProductVersion)"
            Write-Host $runtime
            $runtime | Add-Content (Join-Path $out 'material-environment.txt')
        }
        # Each comparison uses the same page, window position, focus, wallpaper and opacity.
        Backdrop-Capture "seamless-see-through-$mode" $main 3
        $handle = Open-Settings $app $main
        Settings-Press $handle 'Appearance'
        Settings-Select $handle 'Blur' '{END}'
        Wait-For 'save Mica' { Saved 'appearance' 'material' 'mica' }
        Close-Settings $app $handle
        Backdrop-Capture "seamless-mica-$mode" $main 2
        $handle = Open-Settings $app $main
        Settings-Press $handle 'Appearance'
        Settings-Select $handle 'Blur' '{HOME}'
        Wait-For 'save Acrylic' { Saved 'appearance' 'material' 'acrylic' }
        Settings-Toggle $handle 'See-through background'
        Wait-For 'save See-through off' { Saved 'appearance' 'transparent' $false }
        Close-Settings $app $handle
        Backdrop-Capture "seamless-opaque-$mode" $main 1
        $handle = Open-Settings $app $main
        Settings-Press $handle 'Appearance'
        Settings-Toggle $handle 'See-through background'
        Wait-For 'restore See-through for the next capture' { Saved 'appearance' 'transparent' $true }
        Close-Settings $app $handle
        Wait-For 'restore Acrylic after the opaque capture' { [NativeWindowFixture]::Backdrop($main) -eq 3 }
        if ($mode -eq 'dark') { Check-OpaqueFallbacks $app $main }
        Request-Quit
        Wait-For 'quit the screenshot app' { $app.Refresh(); $app.HasExited }
    }

    if (Test-Path $log) { Move-Item -Force $log (Join-Path $env:RUNNER_TEMP 'before-hidden-login.log') }
    [NativeWindowFixture]::MarkAction('start Pi Pocket with Start hidden on', [IntPtr]::Zero)
    $app = Start-Process -FilePath $appExe -ArgumentList '--login' -PassThru
    $fixtureState.appId = $app.Id
    Wait-For 'start the local server at login' { Local-Ready }
    Start-Sleep -Seconds 2 # The native controller also checks the new listener before it opens a session.
    if ([NativeWindowFixture]::Windows($app.Id).Length -ne 0) { throw 'Start hidden showed a window at login' }
    Send-WindowKeys '^+p'
    Wait-For 'open the signed-in session with the saved global shortcut after login' { Signed-In $app }
    $main = Session-Window $app
    if (-not [NativeWindowFixture]::Close($main)) { throw 'Could not request a title-bar close' }
    Wait-For 'hide the session instead of closing the app' { -not $app.HasExited -and -not (Session-Window $app) }
    Send-WindowKeys '^+p'
    Wait-For 'restore the same session window with the global shortcut' { (Session-Window $app) -eq $main }
    $handle = Open-Settings $app (Session-Window $app)
    Settings-Press $handle 'Window'
    Settings-Toggle $handle 'Launch at login'
    Wait-For 'remove Launch at login' { -not (Test-Path $startup) }
    Settings-Toggle $handle 'Start hidden at login'
    Wait-For 'save Start hidden off' { Saved 'window' 'startHidden' $false }
    Settings-Toggle $handle 'Close to tray'
    Wait-For 'save Close to tray off' { Saved 'window' 'closeToTray' $false }
    Request-Quit
    Wait-For 'quit after changing login preferences' { $app.Refresh(); $app.HasExited }
    if (Test-Path $log) { Move-Item -Force $log (Join-Path $env:RUNNER_TEMP 'before-visible-login.log') }
    [NativeWindowFixture]::MarkAction('start Pi Pocket with Start hidden off', [IntPtr]::Zero)
    $app = Start-Process -FilePath $appExe -ArgumentList '--login' -PassThru
    $fixtureState.appId = $app.Id
    Wait-For 'show the signed-in session at login with Start hidden off' { Signed-In $app }
    if (-not [NativeWindowFixture]::Close((Session-Window $app))) { throw 'Could not request a title-bar close' }
    Wait-For 'quit on close with Close to tray off' { $app.Refresh(); $app.HasExited }
    Check-AlternateOrigin
    'Installed Settings persisted across Quit. Checked Windows Startup, both title bars, and the global shortcut. The magenta desktop showed through the page and Desktop Settings with See-through on, with both title bars, and nowhere with it off; the top rows were page content. DWM selected Acrylic and Mica with both title bars; full screen, effects off, High Contrast, and the alternate origin used the opaque fallback.' |
        Set-Content (Join-Path $out 'settings-assertions.txt')
} catch {
    Record-WindowFailure $_.Exception.Message
    if (Test-Path $log) { Select-String -Pattern 'Desktop Settings|shortcut|/api/me' $log | Out-Host }
    throw
} finally {
    if ($app -and -not $app.HasExited) {
        try { Request-Quit; [void]$app.WaitForExit(15000) } catch { Write-Warning $_.Exception.Message }
    }
    if ($hadStartup) { Move-Item -Force "$env:RUNNER_TEMP/window-startup-original.lnk" $startup }
    elseif (Test-Path $startup) { Remove-Item -Force $startup }
    Move-Item -Force "$index.evidence-original" $index
    if ($null -eq $previousTransparency) {
        Remove-ItemProperty -LiteralPath $personalize -Name EnableTransparency -ErrorAction SilentlyContinue
        [NativeWindowFixture]::RefreshDesktopColors()
    } else { Set-Transparency $previousTransparency }
}
