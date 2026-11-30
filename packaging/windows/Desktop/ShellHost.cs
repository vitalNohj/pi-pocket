using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace PiPocket
{
    sealed partial class TrayApp
    {
        readonly string shellFolder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Pi Pocket");
        ShellController controller;
        ShellSettings settings;
        PocketWindow settingsPage;
        Task<int[]> settingsReturnHistory;
        WindowHistoryButtons historyButtons;
        object snapshot;
        string stateFolder;
        string pageAddress;
        int pageGeneration;
        string pageStatus;
        bool localPage;
        bool pageBridge;
        bool restartingServer;
        string[] otherOrigins = new string[0];

        internal int PageGeneration { get { return pageGeneration; } }
        internal bool PageBridge { get { return pageBridge; } }
        internal bool PageDownloadVerified { get; private set; }
        internal bool PageReconnecting { get { return pageStatus == "reconnecting"; } }
        internal string[] OtherOrigins { get { return otherOrigins; } }
        PocketWindow RecoveryTarget
        {
            get
            {
                PocketWindow active = Form.ActiveForm as PocketWindow;
                if (active != null && active.IsCurrent) { return active; }
                if (lastPageWindow != null && lastPageWindow.IsCurrent) { return lastPageWindow; }
                return ActivePocketWindow;
            }
        }

        async void StartShell()
        {
            string custom = Environment.GetEnvironmentVariable("PI_POCKET_DESKTOP_STATE");
            stateFolder = string.IsNullOrEmpty(custom) ? Path.Combine(shellFolder, "desktop") : Path.GetFullPath(custom);
            webDataFolder = Path.Combine(string.IsNullOrEmpty(custom) ? shellFolder : stateFolder, "WebView2 profile");
            bool existing = string.IsNullOrEmpty(custom) && (File.Exists(logFile) ||
                File.Exists(Path.Combine(appDir, "window-bounds.txt")) || File.Exists(Path.Combine(appDir, "desktop-upgrade.txt")));
            bool fresh = !existing && !File.Exists(Path.Combine(stateFolder, "desktop.json"));
            ProcessStartInfo start = new ProcessStartInfo(Path.Combine(appDir, @"node\node.exe"),
                Quote(Path.Combine(appDir, @"desktop-assets\controller\main.mjs")) + " " + Quote(stateFolder) +
                " windows " + Quote(Program.Version) + (existing ? " existing " : " new ") + Quote(Application.ExecutablePath));
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.RedirectStandardInput = true;
            start.RedirectStandardOutput = true;
            start.StandardOutputEncoding = System.Text.Encoding.UTF8;
            start.EnvironmentVariables.Remove("NODE_OPTIONS");
            start.EnvironmentVariables.Remove("NODE_PATH");
            controller = new ShellController(start, packet => OnUi(delegate { ControllerPacket(packet); }),
                () => OnUi(delegate
                {
                    StopUiHeartbeat();
                    StopDictation();
                    LocalNotice("Desktop Settings could not connect to the controller. Try reinstalling Pi Pocket.");
                }));
            StartDictationKey();
            historyButtons = new WindowHistoryButtons(HistoryWindow, NavigateHistory);
            // Without the mouse hook, page-drawn caption buttons cannot act: the windows get Windows' own back.
            WindowFrame.ClicksLost += delegate
            {
                Log("The mouse hook stopped; the windows show Windows' own caption buttons.");
                RefreshWindowPlatform();
            };
            Task<object> subscribed = controller.Call("subscribe");
            StartUiHeartbeat();
            if (openWhenReady && fresh) { OpenSettings("home"); }
            try { ApplySnapshot(await subscribed); }
            catch (InvalidOperationException) { }
            if (openWhenReady && !fresh && pageGeneration == 0 && !quitting && ShellWire.Text(ShellWire.Get(ShellWire.Get(snapshot, "preferences"), "home"), "mode") != "local")
            {
                OpenSettings("home");
            }
        }

        async void ControllerPacket(object packet)
        {
            if (quitting) { return; }
            if (ShellWire.Text(packet, "type") == "state") { ApplySnapshot(ShellWire.Get(packet, "state")); return; }
            if (ShellWire.Text(packet, "type") != "host") { return; }
            int id = ShellWire.Number(packet, "id");
            string action = ShellWire.Text(packet, "action");
            object data = ShellWire.Get(packet, "data");
            object reply;

            try { reply = new { id = id, ok = true, value = await HandleOperation(action, data) }; }
            catch (InvalidOperationException error) { reply = new { id = id, ok = false, error = new { code = "native", message = error.Message } }; }
            catch (Exception) { reply = new { id = id, ok = false, error = new { code = "native", message = "Pi Pocket could not complete this action." } }; }
            try { await controller.Call("host.result", reply); }
            catch (InvalidOperationException) { }
        }

        void ApplySnapshot(object next)
        {
            if (next == null || quitting || ShellWire.Number(snapshot, "revision") > ShellWire.Number(next, "revision")) { return; }
            bool first = snapshot == null;
            snapshot = next;
            ApplyDictationPreferences();
            object notices = ShellWire.Get(ShellWire.Get(next, "preferences"), "notifications");
            Bridge.Notices.Configure(!false.Equals(ShellWire.Get(notices, "enabled")),
                !false.Equals(ShellWire.Get(notices, "sound")), ShellWire.Text(notices, "approve") ?? "full",
                ShellWire.Get(notices, "commandLimit") is int ? ShellWire.Number(notices, "commandLimit") : 120);
            ApplySavedWindowPreferences(next, first);
            if (settings != null) { settings.UpdateState(next); }
            if (window != null) { window.ApplyShellPreferences(); }
            foreach (PocketWindow extra in popups.ToArray()) { extra.ApplyShellPreferences(); }
            var home = ShellWire.Get(next, "home");
            var active = ShellWire.Get(home, "active");
            int generation = ShellWire.Number(active, "generation");
            string status = ShellWire.Text(active, "status");
            string previousStatus = pageStatus;
            pageStatus = status;

            if (generation != pageGeneration)
            {
                PocketWindow preview = ShellWire.Flag(active, "verifiedInView") && window != null && window.IsPreview &&
                    pageAddress == ShellWire.Text(active, "address") ? window : null;
                if (preview != null) { window = null; } // Keep its cookie store alive across promotion.
                try { CloseWindows(keepUnboundNewSession: pageGeneration == 0); }
                catch (InvalidOperationException) { }
                pageGeneration = generation;
                SetBadge(0);
                edgeFallback = false;
                pageAddress = ShellWire.Text(active, "address");
                ready = pageAddress != null;
                url = ready ? new Uri(pageAddress).GetLeftPart(UriPartial.Authority) : null;
                localPage = ShellWire.Text(active, "mode") == "local";
                string kind = ShellWire.Text(active, "kind");
                pageBridge = kind == "pocket";
                PageDownloadVerified = pageBridge || kind == "legacy";
                List<string> origins = new List<string>();
                foreach (object origin in ShellWire.Items(ShellWire.Get(active, "allowedOrigins")))
                {
                    if (origin is string) { origins.Add((string)origin); }
                }
                otherOrigins = origins.ToArray();
                if (preview != null) { OpenVerifiedPreview(preview); }
                else if (ready && (openWhenReady || settings != null && settings.Visible)) { BackToPage(); }
                else if (!ready && openWhenReady) { OpenSettings("home"); }
            }
            else if (previousStatus != status)
            {
                var views = new List<PocketWindow>(popups);
                if (window != null) { views.Add(window); }
                foreach (PocketWindow page in views)
                {
                    if (status == "reconnecting") { page.ConnectionLost(); }
                    else if (previousStatus == "reconnecting" && status == "connected") { page.ConnectionRestored(); }
                }
            }
            if (generation == 0 && openWhenReady && ShellWire.Text(ShellWire.Get(home, "local"), "status") == "error") { OpenSettings("home"); }
            UpdateTrayText();
        }

        internal async void ShellAction(string action, object data = null)
        {
            if (quitting) { return; }
            if (action == "app.quit") { Quit(); return; }
            if (action == "window.open") { OpenWindow(); return; }
            if (action == "window.back" || action == "window.forward")
            {
                NavigateHistory(Form.ActiveForm, action == "window.forward");
                return;
            }
            if (controller == null) { return; }
            var value = new Dictionary<string, object> { { "id", action } };
            if (data != null) { value.Add("data", data); }
            try { await controller.Call("action", value); }
            catch (InvalidOperationException error) { LocalNotice(error.Message); }
        }

        internal async void Report(string name, object data)
        {
            if (controller == null || quitting) { return; }
            try { await controller.Call("host.report", new { @event = name, data = data }); }
            catch (InvalidOperationException) { }
        }

        internal void ReportPage(PocketWindow page)
        {
            if (pageGeneration == 0 || page != RecoveryTarget || page != null && !page.IsCurrent) { return; }
            Report("page", new {
                generation = pageGeneration, committedOrigin = page == null ? null : page.CommittedOrigin,
                recovery = page == null ? "none" : page.RecoveryState,
            });
        }

        void ReloadActivePage()
        {
            PocketWindow page = RecoveryTarget;
            if (page == null) { OpenWindow(); }
            else { page.ReloadPage(); }
        }

        async Task<object> HandleOperation(string action, object data)
        {
            PocketWindow front = RecoveryTarget;
            switch (action)
            {
                case "dictation.toggle": return await DictationOperation("toggle", data);
                case "dictation.copy": return await DictationOperation("copy", data);
                case "dictation.event": return await DictationOperation("event", data);
                case "dictation.showFolder": ShowSpeechModelFolder(); break;
                case "dictation.anywhere.event":
                case "dictation.anywhere.copy":
                case "dictation.anywhere.cancel":
                case "dictation.anywhere.ask":
                case "dictation.anywhere.systemSettings": return AnywhereOperation(action.Substring("dictation.anywhere.".Length), data);
                case "settings.open": OpenSettings(ShellWire.Text(data, "section")); break;
                case "settings.back": Report("diagnostics.action", action); BackToPage(); break;
                case "window.open": OpenWindow(); break;
                case "window.reload": Report("diagnostics.action", action); ReloadActivePage(); break;
                case "window.newSession": Report("diagnostics.action", action); Bridge.NewSession(); break;
                case "window.newWindow": Report("diagnostics.action", action); await NewSessionWindow(); break;
                case "window.back": NavigateHistory(Form.ActiveForm, false); break;
                case "window.forward": NavigateHistory(Form.ActiveForm, true); break;
                case "window.pinned": Bridge.OpenPin("/s/" + ShellWire.Text(data, "id"), ShellWire.Text(data, "feed")); break;
                case "window.zoomIn": if (front != null) { front.Zoom(0.1); } break;
                case "window.zoomOut": if (front != null) { front.Zoom(-0.1); } break;
                case "window.actualSize": if (front != null) { front.Zoom(0); } break;
                case "window.devTools": if (NativeDeveloperTools && front != null && front.Browser != null) { front.Browser.OpenDevToolsWindow(); } break;
                case "window.fullScreen": Report("diagnostics.action", action); if (front != null) { front.ToggleFullScreen(); } break;
                case "window.minimize": if (front != null) { front.WindowState = FormWindowState.Minimized; } break;
                case "window.close": if (Form.ActiveForm != null) { Form.ActiveForm.Close(); } break;
                case "window.shortcut": SetWindowHotkey(ShellWire.Flag(data, "enabled"), ShellWire.Text(data, "shortcut")); break;
                case "window.login.set": return await SetWindowLogin(ShellWire.Flag(data, "enabled"));
                case "window.login.prepare": await PrepareWindowLogin(); break;
                case "notifications.refresh": Bridge.Notices.RefreshPermission(); break;
                case "notifications.systemSettings":
                    Process.Start(new ProcessStartInfo("ms-settings:notifications") { UseShellExecute = true });
                    break;
                case "app.quit": Quit(); break;
                case "help.repository": OpenInDefaultBrowser("https://github.com/vitalNohj/pi-pocket"); break;
                case "help.documentation": OpenInDefaultBrowser("https://github.com/vitalNohj/pi-pocket/blob/desktop-native/docs/desktop-app.md"); break;
                case "help.releases": OpenInDefaultBrowser("https://github.com/vitalNohj/pi-pocket/releases"); break;
                case "preferences.open": await OpenText(Path.Combine(stateFolder, "desktop.json")); break;
                case "logs.open": Report("diagnostics.action", action); await OpenText(Path.Combine(stateFolder, "diagnostics.log")); break;
                case "local.log": Report("diagnostics.action", action); await OpenText(logFile); break;
                case "local.pickFolder": return PickLocalFolder(data);
                case "local.inspect": return await Task.Run(() => InspectLocal(ShellWire.Text(data, "data")));
                case "local.open": Report("diagnostics.action", action); return await Task.Run(() => OpenLocal(data));
                case "local.stop": Report("diagnostics.action", action); return await Task.Run(() => StopLocal());
                case "local.restart": Report("diagnostics.action", action); await RestartLocal(); break;
                case "updates.openDownload": return DesktopUpdates.OpenDownload(ShellWire.Text(data, "url"));
                case "updates.pickInstaller": return DesktopUpdates.PickInstaller(settings);
                default: throw new InvalidOperationException("This action is not available yet.");
            }
            return null;
        }

        Task OpenText(string file)
        {
            return Task.Run(delegate
            {
                if (!File.Exists(file)) { throw new InvalidOperationException("There is no file to show yet."); }
                using (Process.Start(new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "notepad.exe"), Quote(file)) { UseShellExecute = false })) { }
#if DESKTOP_RECOVERY_SMOKE
                if (DiagnosticFixture) { File.WriteAllText(Path.Combine(stateFolder, "opened-file"), file); }
#endif
            });
        }

        internal async void OpenSettings(string section)
        {
            if (quitting || controller == null) { return; }
            Report("diagnostics.action", "settings.open");
            Report("settings.opened", true);
            PocketWindow source = Form.ActiveForm as PocketWindow;
            if (source != null && source.IsCurrent)
            {
                settingsPage = source;
                settingsReturnHistory = null;
            }
            if (settings != null)
            {
                if (section != null) { settings.SelectSection(section); }
                settings.ShowInFront();
                return;
            }
            ShellSettings made = new ShellSettings(this, appIcon, (command, data) => controller.Call(command, data));
            settings = made;
            made.Activated += delegate { RefreshWindowPlatform(); };
            made.Disposed += delegate
            {
                if (settings != made) { return; }
                settings = null;
                ClearSettingsHistory();
            };
            made.Activated += delegate { Bridge.Notices.RefreshPermission(); };
            made.SelectSection(section);
            made.Show();
            made.Activate();
            try
            {
                await made.Initialize(Path.Combine(appDir, @"desktop-assets\settings"));
            }
            catch (Exception)
            {
                if (made.IsDisposed) { return; }
                made.Dispose();
                LocalNotice("Desktop Settings could not open. Install the WebView2 Runtime or run Setup again.");
            }
        }

        // Back always leaves a visible Pi Pocket window in front. With no page to return to,
        // Settings stays; otherwise the page is restored and focused before Settings closes.
        void BackToPage()
        {
            if (settings != null && settingsPage != null && settingsPage.IsCurrent)
            {
                // Keep the bundled view, including the section the user picked in it. The server
                // never sees a Settings URL in its history, nor does it reload when we return.
                settingsReturnHistory = settingsPage.HistoryEntries();
                settingsPage.ShowWindow();
                settings.Hide();
                return;
            }
            if (!ready)
            {
                if (settings != null) { settings.ShowInFront(); }
                else { OpenSettings("home"); }
                return;
            }
            OpenWindow();
            if (settings != null) { settings.Close(); }
        }

        void ClearSettingsHistory()
        {
            settingsPage = null;
            settingsReturnHistory = null;
            if (settings != null && !settings.Visible) { settings.Close(); }
        }

        Task<int[]> PendingSettingsStep(PocketWindow page)
        {
            return page == settingsPage && settings != null && !settings.Visible ? settingsReturnHistory : null;
        }

        internal async void PageHistoryChanged(PocketWindow page)
        {
            Task<int[]> anchor = PendingSettingsStep(page);
            if (anchor == null) { return; }
            Task<int[]> observed = page.HistoryEntries();
            int[] saved = await anchor;
            int[] current = await observed;
            // The IDs include the current entry and the reachable forward branch only.
            if (anchor == PendingSettingsStep(page) && current.Length > 0 &&
                (saved.Length == 0 || Array.IndexOf(current, saved[0]) < 0)) { ClearSettingsHistory(); }
        }

        internal async void NavigateHistory(Form source, bool forward)
        {
            if (quitting || source == null || !source.Visible) { return; }
            if (source == settings)
            {
                if (!forward && settingsPage != null && settingsPage.IsCurrent) { BackToPage(); }
                return;
            }
            PocketWindow page = source as PocketWindow;
            if (page == null || !page.IsCurrent || page.Browser == null) { return; }
            Task<int[]> anchor = forward ? PendingSettingsStep(page) : null;
            if (anchor != null)
            {
                int[] saved = await anchor;
                int[] current = await page.HistoryEntries();
                if (!page.IsCurrent || Form.ActiveForm != page) { return; }
                if (anchor == PendingSettingsStep(page) && saved.Length > 0 && current.Length > 0 && saved[0] == current[0])
                {
                    settings.Show();
                    settings.Activate();
                    Report("settings.opened", true);
                    return;
                }
            }
            if (forward && page.Browser.CanGoForward) { page.Browser.GoForward(); }
            else if (!forward && page.Browser.CanGoBack) { page.Browser.GoBack(); }
        }

        internal static int HistoryArrow(Keys key)
        {
            return key == (Keys.Alt | Keys.Left) ? -1 : key == (Keys.Alt | Keys.Right) ? 1 : 0;
        }

        Form HistoryWindow()
        {
            Form active = Form.ActiveForm;
            PocketWindow page = active as PocketWindow;
            return !quitting && active != null && active.Visible && (active == settings || page != null && page.IsCurrent)
                ? active : null;
        }

        internal bool HandleHistoryMessage(Form owner, ref Message message)
        {
            // Some input devices send WM_APPCOMMAND directly instead of mouse events.
            if (message.Msg != 0x0319 || owner != HistoryWindow()) { return false; }
            int command = (int)((message.LParam.ToInt64() >> 16) & 0x0fff);
            if (command != 1 && command != 2) { return false; } // BROWSER_BACKWARD / BROWSER_FORWARD
            owner.BeginInvoke((MethodInvoker)delegate { NavigateHistory(owner, command == 2); });
            message.Result = new IntPtr(1);
            return true;
        }

        internal void MainClosed()
        {
            OnUi(delegate
            {
                if (popups.Count == 0) { Quit(); }
            });
        }
    }

    // WebView2's child belongs to the browser process; it can consume X buttons before the form
    // sees them. Match only X button pairs that begin and end over the same foreground app view.
    // It also records each left press and release, which a page-drawn caption button must follow
    // (WindowFrame.PageCaption).
    sealed class WindowHistoryButtons : IDisposable
    {
        const int Down = 0x020B, Up = 0x020C, LeftDown = 0x0201, LeftUp = 0x0202;
        readonly Func<Form> front;
        readonly Action<Form, bool> navigate;
        readonly Form[] pressed = new Form[2];
        readonly Hook callback;
        readonly IntPtr hook;

        public WindowHistoryButtons(Func<Form> front, Action<Form, bool> navigate)
        {
            this.front = front;
            this.navigate = navigate;
            callback = OnMouse;
            hook = SetWindowsHookEx(14, callback, GetModuleHandle(null), 0); // WH_MOUSE_LL
            WindowFrame.RecordMouse();
            WindowFrame.ClicksRecorded = hook != IntPtr.Zero;
        }

        IntPtr OnMouse(int code, IntPtr message, IntPtr data)
        {
            int kind = message.ToInt32();
            if (code == 0) { WindowFrame.RecordMouse(); }
            if (code == 0 && (kind == LeftDown || kind == LeftUp))
            {
                // The window that takes the press: the top-level window under the pointer. A press on a window in
                // the background also activates it, so it need not be in front yet.
                var at = new Point { X = Marshal.ReadInt32(data), Y = Marshal.ReadInt32(data, 4) };
                WindowFrame.RecordLeftButton(kind == LeftDown, new System.Drawing.Point(at.X, at.Y),
                    GetAncestor(WindowFromPoint(at), 2)); // GA_ROOT
            }
            if (code == 0 && (kind == Down || kind == Up))
            {
                int button = (Marshal.ReadInt32(data, 8) >> 16) - 1; // High word of MSLLHOOKSTRUCT.mouseData.
                if (button == 0 || button == 1)
                {
                    Form owner = front();
                    var cursor = new Point { X = Marshal.ReadInt32(data), Y = Marshal.ReadInt32(data, 4) };
                    if (owner != null && (owner.Handle != GetForegroundWindow() ||
                        owner.Handle != GetAncestor(WindowFromPoint(cursor), 2))) { owner = null; } // GA_ROOT
                    if (kind == Down)
                    {
                        pressed[button] = owner;
                        if (owner != null) { return new IntPtr(1); }
                    }
                    else
                    {
                        Form start = pressed[button];
                        pressed[button] = null;
                        if (owner != null && owner == start)
                        {
                            owner.BeginInvoke((MethodInvoker)delegate { if (owner == front()) { navigate(owner, button == 1); } });
                            return new IntPtr(1);
                        }
                    }
                }
            }
            return CallNextHookEx(hook, code, message, data);
        }

        public void Dispose()
        {
            WindowFrame.ClicksRecorded = false;
            if (hook != IntPtr.Zero) { UnhookWindowsHookEx(hook); }
            Array.Clear(pressed, 0, pressed.Length);
        }

        [StructLayout(LayoutKind.Sequential)] struct Point { public int X, Y; }
        delegate IntPtr Hook(int code, IntPtr message, IntPtr data);
        [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, Hook handler, IntPtr module, uint thread);
        [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
        [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
    }
}
