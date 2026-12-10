# Run after the normal installed app smoke has quit. Do not change any files outside the runner's disposable profile.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class NativeWindowFixture {
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    delegate bool Visit(IntPtr w, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visit fn, IntPtr p);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out int process);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr w);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr w, uint flags);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr w, out Rect r);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr w, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr w, ref Point p);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr w);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr w, int command);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr w, uint message, IntPtr wParam, IntPtr lParam);
    // A raw WM_CLOSE can be classified as TaskManagerClosing, not a user title-bar close.
    public static bool Close(IntPtr w) {
        MarkAction("close with the native title bar", w);
        return PostMessage(w, 0x0112, new IntPtr(0xf060), IntPtr.Zero);
    }
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr w, int attribute, out Rect bounds, int size);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr w, int attribute, out int value, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool SystemParametersInfo(uint action, uint param, string value, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr w, uint message, IntPtr wp, string lp, uint flags, uint timeout, out IntPtr result);
    public static void RefreshDesktopColors() {
        IntPtr result;
        SendMessageTimeout(new IntPtr(0xffff), 0x001a, IntPtr.Zero, "ImmersiveColorSet", 2, 100, out result);
    }
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
    public static IntPtr[] Windows(int process) {
        var windows = new List<IntPtr>();
        EnumWindows((w, p) => {
            int owner;
            Rect r;
            GetWindowThreadProcessId(w, out owner);
            if (owner == process && IsWindowVisible(w) && GetWindowRect(w, out r) && r.Right - r.Left >= 400) {
                windows.Add(w);
            }
            return true;
        }, IntPtr.Zero);
        return windows.ToArray();
    }
    public static string Title(IntPtr w) {
        var text = new StringBuilder(200);
        GetWindowText(w, text, text.Capacity);
        return text.ToString();
    }
    public static int FrameTop(IntPtr w) {
        Rect rect;
        var origin = new Point();
        return GetWindowRect(w, out rect) && ClientToScreen(w, ref origin) ? origin.Y - rect.Top : -1;
    }
    public static int Backdrop(IntPtr w) {
        int value;
        return DwmGetWindowAttribute(w, 38, out value, 4) == 0 ? value : 0;
    }
    public static string LastAction { get; private set; }
    public static string BeforeAction { get; private set; }
    public static void MarkAction(string action, IntPtr target) {
        LastAction = action;
        IntPtr front = GetForegroundWindow();
        BeforeAction = String.Format("target=0x{0:x} '{1}', foreground=0x{2:x} '{3}'",
            target.ToInt64(), Title(target), front.ToInt64(), Title(front));
    }
    public static void Click(IntPtr w, int x, int y) {
        MarkAction(String.Format("click client position {0},{1}", x, y), w);
        var p = new Point { X = x, Y = y };
        if (!ClientToScreen(w, ref p)) { throw new InvalidOperationException("Cannot locate the click target."); }
        ClickScreen(w, p);
    }
    public static void ClickMaximize(IntPtr w) { ClickCaptionButton(w, 1); }
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr w);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr w, uint message, IntPtr wp, IntPtr lp);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr w, StringBuilder name, int size);
    static readonly string[] ButtonNames = { "minimize", "maximize", "close" };
    // HTMINBUTTON, HTMAXBUTTON, HTCLOSE: what the window must answer over each of its caption buttons.
    static readonly int[] ButtonHits = { 8, 9, 20 };
    // The center of a caption button on the screen: DWM's button group, split in three (minimize, maximize, close).
    public static Point CaptionButton(IntPtr w, int index) {
        Rect window, buttons;
        if (!GetWindowRect(w, out window) || DwmGetWindowAttribute(w, 5, out buttons, Marshal.SizeOf(typeof(Rect))) != 0 ||
            buttons.Right <= buttons.Left || buttons.Bottom <= buttons.Top) {
            throw new InvalidOperationException("No native caption bounds");
        }
        int width = (buttons.Right - buttons.Left) / 3;
        return new Point { X = window.Left + buttons.Left + width * index + width / 2,
            Y = window.Top + (buttons.Top + buttons.Bottom) / 2 };
    }
    // What a pointer over the button reaches: the window under it, and the frame's hit test there. A child window
    // there (the page) takes the click from the button.
    public static string ButtonProblem(IntPtr w, int index) {
        Point p = CaptionButton(w, index);
        IntPtr under = WindowFromPoint(p);
        int hit = SendMessage(w, 0x0084, IntPtr.Zero, new IntPtr((p.X & 0xffff) | ((p.Y & 0xffff) << 16))).ToInt32();
        var name = new StringBuilder(100);
        GetClassName(under, name, name.Capacity);
        Rect window, buttons;
        GetWindowRect(w, out window);
        DwmGetWindowAttribute(w, 5, out buttons, Marshal.SizeOf(typeof(Rect)));
        var origin = new Point();
        ClientToScreen(w, ref origin);
        string seen = String.Format("{0} at {1},{2} (window {3},{4} to {5},{6}, client top {7}, DWM buttons {8},{9} to {10},{11}, " +
            "zoomed {12}): under 0x{13:x} '{14}', hit test {15}",
            ButtonNames[index], p.X, p.Y, window.Left, window.Top, window.Right, window.Bottom, origin.Y,
            buttons.Left, buttons.Top, buttons.Right, buttons.Bottom, IsZoomed(w), under.ToInt64(), name, hit);
        Console.WriteLine(seen);
        return under != w ? "a child window covers the " + seen : hit != ButtonHits[index] ? "the frame does not answer the " + seen : null;
    }
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr w, out Rect r);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr w);
    [DllImport("user32.dll")] static extern int GetSystemMetricsForDpi(int metric, uint dpi);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr w, int index);
    // captionButtons "page": the page draws the three buttons, 46 x 32 each at 96 dpi, at the top right of the client
    // area. Maximized, the client area starts above the screen by the frame's height (WindowFrame.OffscreenTop).
    public static Point PageCaptionButton(IntPtr w, int index) {
        Rect client;
        var origin = new Point();
        if (!GetClientRect(w, out client) || !ClientToScreen(w, ref origin)) { throw new InvalidOperationException("No client area"); }
        uint dpi = Math.Max(96u, GetDpiForWindow(w));
        int width = (int)(138 * dpi / 96), height = (int)(32 * dpi / 96);
        int top = IsZoomed(w) ? GetSystemMetricsForDpi(33, dpi) + GetSystemMetricsForDpi(92, dpi) : 0;
        int left = client.Right - width;
        return new Point { X = origin.X + left + width * index / 3 + width / 6, Y = origin.Y + top + height / 2 };
    }
    // The page's buttons are the page: the pointer reaches the WebView there (client area, HTCLIENT), and the window
    // has no WS_SYSMENU, so DWM draws no buttons and no band of its own.
    public static string PageButtonProblem(IntPtr w, int index) {
        Point p = PageCaptionButton(w, index);
        IntPtr under = WindowFromPoint(p);
        int hit = SendMessage(w, 0x0084, IntPtr.Zero, new IntPtr((p.X & 0xffff) | ((p.Y & 0xffff) << 16))).ToInt32();
        bool systemMenu = (GetWindowLong(w, -16) & 0x00080000) != 0;
        var name = new StringBuilder(100);
        GetClassName(under, name, name.Capacity);
        string seen = String.Format("page {0} at {1},{2} (zoomed {3}): under 0x{4:x} '{5}' in 0x{6:x}, hit test {7}, WS_SYSMENU {8}",
            ButtonNames[index], p.X, p.Y, IsZoomed(w), under.ToInt64(), name, GetAncestor(under, 2).ToInt64(), hit, systemMenu);
        Console.WriteLine(seen);
        return GetAncestor(under, 2) != w ? "another window covers the " + seen :
            hit != 1 ? "the frame takes the pointer from the " + seen :
            systemMenu ? "DWM still draws its own buttons under the " + seen : null;
    }
    public static void ClickPageCaptionButton(IntPtr w, int index) {
        MarkAction("click the page's " + ButtonNames[index] + " button", w);
        ClickScreen(w, PageCaptionButton(w, index));
    }
    // The brightness of one screen pixel at a client position: a modal's backdrop dims the page under it.
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr w);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr w, IntPtr dc);
    [DllImport("gdi32.dll")] static extern uint GetPixel(IntPtr dc, int x, int y);
    public static int Brightness(IntPtr w, int x, int y) {
        var p = new Point { X = x, Y = y };
        if (!ClientToScreen(w, ref p)) { throw new InvalidOperationException("Cannot locate the pixel."); }
        IntPtr screen = GetDC(IntPtr.Zero);
        if (screen == IntPtr.Zero) { throw new InvalidOperationException("Cannot read the screen."); }
        uint c; // COLORREF: 0x00bbggrr
        try { c = GetPixel(screen, p.X, p.Y); } finally { ReleaseDC(IntPtr.Zero, screen); }
        if (c == 0xffffffff) { throw new InvalidOperationException("Cannot read the pixel."); }
        return ((int)(c & 0xff) * 299 + (int)((c >> 8) & 0xff) * 587 + (int)((c >> 16) & 0xff) * 114) / 1000;
    }
    // A real pointer click on the button, as a person makes it: the pointer moves there, then presses and releases.
    // Foreground is not enough after a minimize: the runner's console can stay above the restored window in the z-order.
    // Topmost and back puts the window at the top, where a person sees a window they just restored.
    public static void Raise(IntPtr w) {
        SetWindowPos(w, new IntPtr(-1), 0, 0, 0, 0, 0x13); // HWND_TOPMOST, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE
        SetWindowPos(w, new IntPtr(-2), 0, 0, 0, 0, 0x13); // HWND_NOTOPMOST
        SetForegroundWindow(w);
    }
    public static void ClickCaptionButton(IntPtr w, int index) {
        MarkAction("click the native " + ButtonNames[index] + " button", w);
        ClickScreen(w, CaptionButton(w, index));
    }
    static void ClickScreen(IntPtr target, Point p) {
        if (!SetCursorPos(p.X, p.Y)) { throw new InvalidOperationException("Cannot position the pointer."); }
        var timer = Stopwatch.StartNew();
        IntPtr hit;
        string obstruction = null;
        do {
            hit = GetAncestor(WindowFromPoint(p), 2); // GA_ROOT
            if (hit == target) { break; }
            if (obstruction == null) { obstruction = String.Format("0x{0:x} '{1}'", hit.ToInt64(), Title(hit)); }
            Thread.Sleep(100);
        } while (timer.Elapsed.TotalSeconds < 15);
        if (hit != target) {
            throw new InvalidOperationException("The click point is covered by '" + Title(hit) + "'. No click sent.");
        }
        if (obstruction != null) { Console.WriteLine("Waited at {0},{1} for {2} to clear.", p.X, p.Y, obstruction); }
        mouse_event(2, 0, 0, 0, UIntPtr.Zero);
        mouse_event(4, 0, 0, 0, UIntPtr.Zero);
    }
}
'@
[void][NativeWindowFixture]::SetProcessDPIAware()

function Wait-For($reason, $condition) {
    try {
        # Up to 60 seconds, checked 4 times a second: a state change is seen soon after it happens.
        foreach ($try in 1..240) {
            if (& $condition) { return }
            Start-Sleep -Milliseconds 250
        }
        throw "The window fixture did not $reason."
    } catch {
        Record-WindowFailure $_.Exception.Message
        throw
    }
}

# Real pointer clicks on the three caption buttons, restored and maximized: minimize, then maximize and restore, then
# close. Before each state, the pointer's view of each button (the window under it, the frame's hit test) is recorded,
# so a failure says whether the page covers the button or the frame does not answer it.
function Caption-Problem($window, $index, $page) {
    if ($page) { return [NativeWindowFixture]::PageButtonProblem($window, $index) }
    return [NativeWindowFixture]::ButtonProblem($window, $index)
}

function Click-Caption($window, $index, $page) {
    if ($page) { [NativeWindowFixture]::ClickPageCaptionButton($window, $index) }
    else { [NativeWindowFixture]::ClickCaptionButton($window, $index) }
}

# Real pointer clicks on the three caption buttons, restored and maximized: minimize, then maximize and restore, then
# close. $page: the page draws them (captionButtons "page"), else DWM does ("system"). Before each state, the pointer's
# view of each button (the window under it, the frame's hit test) is recorded, so a failure says whether something
# covers the button or the frame does not answer it.
function Test-CaptionButtons($app, $window, $label, $page) {
    $problems = @()
    foreach ($state in @('restored', 'maximized')) {
        [NativeWindowFixture]::Raise($window)
        Wait-For "bring the $state window to the foreground" { [NativeWindowFixture]::GetForegroundWindow() -eq $window }
        if ($state -eq 'maximized') {
            Click-Caption $window 1 $page
            Wait-For "maximize with the caption button ($label)" { [NativeWindowFixture]::IsZoomed($window) }
            Start-Sleep -Seconds 1
        }
        Screenshot "$label-$state-buttons"
        foreach ($index in 0..2) {
            $problem = Caption-Problem $window $index $page
            if ($problem) { $problems += "$label, $($state): $problem" }
        }
        Click-Caption $window 0 $page
        Wait-For "minimize with the caption button ($label, $state)" { [NativeWindowFixture]::IsIconic($window) }
        [NativeWindowFixture]::MarkAction("show the $state window again", $window)
        [void][NativeWindowFixture]::ShowWindow($window, 9) # SW_RESTORE: back to the state it had
        Wait-For "show the window again ($label, $state)" {
            -not [NativeWindowFixture]::IsIconic($window) -and
                [NativeWindowFixture]::IsZoomed($window) -eq ($state -eq 'maximized')
        }
        Start-Sleep -Seconds 1
    }
    [NativeWindowFixture]::Raise($window)
    Click-Caption $window 1 $page
    Wait-For "restore with the caption button ($label)" { -not [NativeWindowFixture]::IsZoomed($window) }
    Start-Sleep -Seconds 1
    Click-Caption $window 1 $page
    Wait-For "maximize again with the caption button ($label)" { [NativeWindowFixture]::IsZoomed($window) }
    Start-Sleep -Seconds 1
    # Close keeps the app in the tray (closeToTray is on by default): the window goes, the app stays.
    Click-Caption $window 2 $page
    Wait-For "close with the caption button ($label)" { [NativeWindowFixture]::Windows($app.Id).Length -eq 0 }
    $app.Refresh()
    if ($app.HasExited) { throw "Close quit the app instead of keeping it in the tray ($label)" }
    # A click can work even where the pointer's view looks wrong; report both.
    if ($problems.Count -gt 0) { throw ($problems -join '; ') }
}

# With a modal open (the fixture's <dialog>, as the Access and Voice Call sheets cover the page): the caption buttons
# stay above its backdrop and take real clicks, restored and maximized, and the modal's own close button still works.
# The backdrop dims the page; the pixel under it says whether the modal is open.
function Test-CaptionButtonsOverModal($window, $label, $page) {
    [NativeWindowFixture]::Raise($window)
    Wait-For "bring the window to the foreground ($label modal)" { [NativeWindowFixture]::GetForegroundWindow() -eq $window }
    $before = [NativeWindowFixture]::Brightness($window, 760, 560)
    [NativeWindowFixture]::Click($window, 344, 274)
    # A see-through window over the runner's dark desktop is dark already: compare by ratio.
    Wait-For "open the fixture modal ($label)" { [NativeWindowFixture]::Brightness($window, 760, 560) -lt [Math]::Floor($before * 0.75) }
    $problems = @()
    foreach ($state in @('restored', 'maximized')) {
        if ($state -eq 'maximized') {
            Click-Caption $window 1 $page
            Wait-For "maximize over the modal ($label)" { [NativeWindowFixture]::IsZoomed($window) }
            Start-Sleep -Seconds 1
        }
        Screenshot "$label-modal-$state"
        foreach ($index in 0..2) {
            $problem = Caption-Problem $window $index $page
            if ($problem) { $problems += "$label modal, $($state): $problem" }
        }
        Click-Caption $window 0 $page
        Wait-For "minimize over the modal ($label, $state)" { [NativeWindowFixture]::IsIconic($window) }
        [NativeWindowFixture]::MarkAction("show the $state window with its modal again", $window)
        [void][NativeWindowFixture]::ShowWindow($window, 9)
        Wait-For "show the window with its modal again ($label, $state)" {
            -not [NativeWindowFixture]::IsIconic($window) -and
                [NativeWindowFixture]::IsZoomed($window) -eq ($state -eq 'maximized')
        }
        [NativeWindowFixture]::Raise($window)
        Start-Sleep -Seconds 1
    }
    Click-Caption $window 1 $page
    Wait-For "restore over the modal ($label)" { -not [NativeWindowFixture]::IsZoomed($window) }
    Start-Sleep -Seconds 1
    # The modal's own close button, then the page is no longer dimmed.
    [NativeWindowFixture]::Click($window, 576, 144)
    Wait-For "close the fixture modal with its own button ($label)" {
        [Math]::Abs([NativeWindowFixture]::Brightness($window, 760, 560) - $before) -le [Math]::Max(6, $before / 10)
    }
    if ($problems.Count -gt 0) { throw ($problems -join '; ') }
}

function Request-Quit {
    [NativeWindowFixture]::MarkAction('request app Quit', [IntPtr]::Zero)
    $request = Start-Process -FilePath $appExe -ArgumentList '--quit' -PassThru
    if (-not $request.WaitForExit(10000)) {
        Record-WindowFailure 'The window fixture could not send Quit.'
        Stop-Process -Id $request.Id -ErrorAction SilentlyContinue
        throw 'The window fixture could not send Quit.'
    }
    if ($request.ExitCode -ne 0) { throw 'The Quit command failed.' }
}

function Screenshot($file) {
    $rect = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bitmap = [System.Drawing.Bitmap]::new($rect.Width, $rect.Height)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.CopyFromScreen($rect.Location, [System.Drawing.Point]::Empty, $rect.Size)
        $bitmap.Save((Join-Path $out "$file.png"), [System.Drawing.Imaging.ImageFormat]::Png)
    } finally { $graphics.Dispose(); $bitmap.Dispose() }
}

function Record-WindowFailure($reason) {
    if ($fixtureState.failure) { return }
    $fixtureState.failure = $true
    $file = "$($fixtureState.phase)-failure"
    $summary = @(
        "Failure: $reason"
        "Last UI action: $([NativeWindowFixture]::LastAction)"
        "Before the action: $([NativeWindowFixture]::BeforeAction)"
    )
    $summary | Set-Content (Join-Path $out "$file.txt")
    $summary | Out-Host
    try {
        & $inputDriver $fixtureState.appId 'window-state' (Join-Path $out "$file.png") |
            Tee-Object -FilePath (Join-Path $out "$file.txt") -Append | Out-Host
        if ($LASTEXITCODE -ne 0) { Screenshot $file }
    } catch { Write-Warning "Window failure evidence: $($_.Exception.Message)" }
}

function Send-WindowKeys($keys, $target = [IntPtr]::Zero) {
    [NativeWindowFixture]::MarkAction("send $keys", $target)
    if ($target -ne [IntPtr]::Zero -and [NativeWindowFixture]::GetForegroundWindow() -ne $target) {
        [void][NativeWindowFixture]::SetForegroundWindow($target)
        Wait-For 'bring the target window to the foreground' { [NativeWindowFixture]::GetForegroundWindow() -eq $target }
        Write-Host "Focused '$([NativeWindowFixture]::Title($target))' before sending $keys ($([NativeWindowFixture]::BeforeAction))."
    }
    [System.Windows.Forms.SendKeys]::SendWait($keys)
}

function Open-Settings($app, $window) {
    Send-WindowKeys '^{,}' $window
    Wait-For 'open Desktop Settings' { [NativeWindowFixture]::Windows($app.Id) | Where-Object { [NativeWindowFixture]::Title($_) -like 'Desktop Settings*' } }
    Start-Sleep -Seconds 1
    $settingsWindow = [NativeWindowFixture]::Windows($app.Id) | Where-Object { [NativeWindowFixture]::Title($_) -like 'Desktop Settings*' } | Select-Object -First 1
    # The HWND exists before the Settings WebView has loaded its controls.
    & $inputDriver $app.Id 'expect-text' ([NativeWindowFixture]::Title($settingsWindow)) 'Window' | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'The Desktop Settings controls did not load.' }
    return $settingsWindow
}

function Saved($section, $name, $value) {
    # Do not hold the file against atomic replacement while polling it.
    $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
    $reader = [IO.StreamReader]::new([IO.File]::Open($preferences, 'Open', 'Read', $share))
    try {
        $saved = $reader.ReadToEnd() | ConvertFrom-Json
        return $saved.preferences.$section.$name -eq $value
    } finally { $reader.Dispose() }
}

# Drive Settings controls by their accessible names, not by viewport points.
function Settings-Input($handle, $operation, $name) {
    & $inputDriver $fixtureState.appId $operation ([NativeWindowFixture]::Title($handle)) $name | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Desktop Settings: $operation '$name' failed." }
}

function Settings-Press($handle, $name) { Settings-Input $handle 'press' $name; Start-Sleep -Milliseconds 400 }
function Settings-Toggle($handle, $name) { Settings-Input $handle 'toggle-check' $name }

function Settings-Select($handle, $name, $keys) {
    Settings-Input $handle 'focus-choice' $name
    Send-WindowKeys ($keys + '{ENTER}') $handle
}

$appExe = Join-Path $env:APP 'Pi Pocket.exe'
$log = Join-Path $env:APP 'launcher.log'
$page = Join-Path (Split-Path $env:MANIFEST) 'web\app.js'
$out = Join-Path $env:RUNNER_TEMP 'window-evidence'
$inputDriver = Join-Path $env:RUNNER_TEMP 'window-input.exe'
$fixtureState = @{ phase = 'window'; appId = 0; failure = $false }
$env:PI_POCKET_DESKTOP_STATE = Join-Path $env:RUNNER_TEMP 'window-state'
$env:PI_POCKET_DIR = Join-Path $env:RUNNER_TEMP 'window-data'
New-Item -ItemType Directory -Force $out, $env:PI_POCKET_DESKTOP_STATE | Out-Null
$preferences = Join-Path $env:PI_POCKET_DESKTOP_STATE 'desktop.json'
$downloads = Join-Path $env:USERPROFILE 'Downloads'
New-Item -ItemType Directory -Force $downloads | Out-Null
$existing = Join-Path $downloads 'window-fixture.txt'
$completed = Join-Path $downloads 'window-fixture (2).txt'
try {
    [NativeWindowFixture]::MarkAction('prepare the native window fixture', [IntPtr]::Zero)
    Set-Content -Path $existing -Value 'Keep the existing file'
    Copy-Item $page "$page.saved"
    node "${PSScriptRoot}/window-fixture.mjs" $env:MANIFEST (Join-Path $env:RUNNER_TEMP 'window-files')
    if ($LASTEXITCODE -ne 0) { throw 'Could not prepare the window fixture' }
    # Seamless and See-through run with the page's caption buttons (the default) and with the system's.
    foreach ($chrome in @('system', 'seamless', 'see-through', 'seamless-system-buttons', 'see-through-system-buttons')) {
        $fixtureState.phase = $chrome
        [NativeWindowFixture]::MarkAction("start Pi Pocket with $chrome title bar", [IntPtr]::Zero)
        # The existing chrome/download proof covers both styles. The Settings proof changes these with the UI.
        # See-through is the seamless title bar over the window's material, at the usual opacity.
        @{ schemaVersion = 1; windowPreferencesVersion = 2; preferences = @{
            home = @{ mode = 'local' }
            window = @{ closeToTray = $true; titleBar = $(if ($chrome -eq 'system') { 'system' } else { 'seamless' })
                captionButtons = $(if ($chrome -like '*-system-buttons') { 'system' } else { 'page' }) }
            appearance = @{ transparent = $chrome -like 'see-through*'; opacity = 82 }
        } } | ConvertTo-Json -Depth 4 -Compress | Set-Content $preferences -Encoding utf8NoBOM
        if (Test-Path $log) { Move-Item -Force $log (Join-Path $env:RUNNER_TEMP "window-before-$chrome.log") }
        $app = Start-Process -FilePath $appExe -PassThru
        $fixtureState.appId = $app.Id
        Wait-For 'sign in' { (Test-Path $log) -and (Select-String -Quiet -SimpleMatch '/api/me answered 200.' $log) }
        Wait-For 'open the main window' { [NativeWindowFixture]::Windows($app.Id).Length -eq 1 }
        $window = [NativeWindowFixture]::Windows($app.Id)[0]
        $work = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
        # The app keeps the maximized state from the last close (the caption button pass ends maximized), and
        # SetWindowPos moves a maximized window without restoring it: restore it first.
        if ([NativeWindowFixture]::IsZoomed($window)) {
            [NativeWindowFixture]::MarkAction("restore the window that opened maximized ($chrome)", $window)
            [void][NativeWindowFixture]::ShowWindow($window, 9) # SW_RESTORE
            Wait-For "restore the window that opened maximized ($chrome)" { -not [NativeWindowFixture]::IsZoomed($window) }
        }
        [void][NativeWindowFixture]::SetWindowPos($window, [IntPtr]::Zero, ($work.X + 36), ($work.Y + 36), 900, 625, 0x14)
        [void][NativeWindowFixture]::SetForegroundWindow($window)
        Start-Sleep -Seconds 2
        Screenshot "$chrome-light"
        $pageButtons = $chrome -in @('seamless', 'see-through')
        if ($chrome -ne 'seamless' -and $chrome -ne 'system') {
            Test-CaptionButtonsOverModal $window $chrome $pageButtons
            Test-CaptionButtons $app $window $chrome $pageButtons
            Request-Quit
            Wait-For 'quit' { $app.Refresh(); $app.HasExited }
            continue
        }
        if ($chrome -eq 'seamless') {
            Click-Caption $window 1 $true
            Wait-For 'maximize with the caption button' { [NativeWindowFixture]::IsZoomed($window) }
            Start-Sleep -Seconds 1 # The browser paints the enlarged surface after the HWND changes state.
            Screenshot 'seamless-maximized'
            [NativeWindowFixture]::MarkAction('restore the main window', $window)
            [void][NativeWindowFixture]::ShowWindow($window, 9) # SW_RESTORE
            Wait-For 'restore the window' { -not [NativeWindowFixture]::IsZoomed($window) }
            Start-Sleep -Seconds 1
            [NativeWindowFixture]::Click($window, 616, 212)
            Wait-For 'save the session file without replacing the existing file' { Test-Path -LiteralPath $completed }
            if ((Get-Content -Raw $completed).Trim() -ne 'Pi Pocket desktop download fixture' -or
                (Get-Content -Raw $existing).Trim() -ne 'Keep the existing file') { throw 'The saved file or the existing file is wrong' }
            Start-Sleep -Seconds 2 # Let Explorer reveal the saved file before the capture.
            Screenshot 'download'
            # Explorer takes foreground when it reveals the file. A click in the exposed sidebar
            # restores real user focus even when Windows declines SetForegroundWindow.
            if ([NativeWindowFixture]::GetForegroundWindow() -ne $window) {
                [void][NativeWindowFixture]::SetForegroundWindow($window)
                if ([NativeWindowFixture]::GetForegroundWindow() -ne $window) {
                    [NativeWindowFixture]::Click($window, 20, 72)
                }
                Wait-For 'return focus from Explorer to Pi Pocket' { [NativeWindowFixture]::GetForegroundWindow() -eq $window }
            }
            [NativeWindowFixture]::Click($window, 752, 212)
            Wait-For 'open the Save dialog' { [NativeWindowFixture]::Windows($app.Id).Length -ge 2 }
            Screenshot 'save-dialog'
            Wait-For 'show the Save As window' { [NativeWindowFixture]::Windows($app.Id) | Where-Object { [NativeWindowFixture]::Title($_) -eq 'Save As' } }
            $dialog = [NativeWindowFixture]::Windows($app.Id) | Where-Object { [NativeWindowFixture]::Title($_) -eq 'Save As' } | Select-Object -First 1
            Send-WindowKeys '{ESC}' $dialog
            Wait-For 'close the Save dialog' { [NativeWindowFixture]::Windows($app.Id).Length -eq 1 }
            if (Test-Path (Join-Path $downloads 'window-dialog.txt')) { throw 'A general download skipped the dialog' }
        }
        [void][NativeWindowFixture]::SetForegroundWindow($window)
        [NativeWindowFixture]::Click($window, 344, 212)
        Start-Sleep -Seconds 2
        Screenshot "$chrome-dark"
        [NativeWindowFixture]::Click($window, 480, 212)
        Wait-For 'open a second window' { [NativeWindowFixture]::Windows($app.Id).Length -eq 2 }
        $extra = [NativeWindowFixture]::Windows($app.Id) | Where-Object { $_ -ne $window } | Select-Object -First 1
        [void][NativeWindowFixture]::SetWindowPos($extra, [IntPtr]::Zero, ($work.X + 340), ($work.Y + 160), 620, 510, 0x14)
        Start-Sleep -Seconds 2
        Screenshot "$chrome-two-windows"
        if ($chrome -eq 'seamless') {
            [void][NativeWindowFixture]::SetForegroundWindow($extra)
            Wait-For 'bring the second window to the foreground' { [NativeWindowFixture]::GetForegroundWindow() -eq $extra }
            Click-Caption $extra 2 $true
            Wait-For 'close the second window with its caption button' { [NativeWindowFixture]::Windows($app.Id).Length -eq 1 }
            Test-CaptionButtonsOverModal $window $chrome $true
            Test-CaptionButtons $app $window $chrome $true
        }
        Request-Quit
        Wait-For 'quit' { $app.Refresh(); $app.HasExited }
    }
    Move-Item -Force "$page.saved" $page
    $fixtureState.phase = 'settings'
    & "$PSScriptRoot/window-settings-windows.ps1"
    $fixtureState.phase = 'downloads'
    $fixtureState.appId = 0 # The download fixture records its own process and input.
    [NativeWindowFixture]::MarkAction('run the installed session download tests', [IntPtr]::Zero)
    node "$PSScriptRoot/window-evidence.mjs" downloads $appExe $inputDriver $out
    if ($LASTEXITCODE -ne 0) { throw 'The installed session download tests failed' }
    'System and Seamless; light and dark; native maximize; a second window; existing name kept; Save dialog cancelled; minimize, maximize, restore and close clicked, restored and maximized, with and without a modal, Seamless and See-through, page and system caption buttons.' |
        Set-Content (Join-Path $out 'assertions.txt')
} catch {
    Record-WindowFailure $_.Exception.Message
    Get-ChildItem -LiteralPath $downloads -Filter 'window-fixture*' | Select-Object Name, Length | Out-Host
    if (Test-Path $log) { Select-String -Pattern 'download|/api/me' $log | Out-Host }
    throw
} finally {
    if ($app -and -not $app.HasExited) {
        try { Request-Quit } catch { Write-Warning $_.Exception.Message }
    }
    if (Test-Path "$page.saved") { Move-Item -Force "$page.saved" $page }
    Remove-Item -Force $existing, $completed -ErrorAction SilentlyContinue
}
