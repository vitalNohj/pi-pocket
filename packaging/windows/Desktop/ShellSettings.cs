using System;
using System.Collections.Generic;
using System.Drawing;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace PiPocket
{
    sealed class ShellSettings : Form
    {
        const string Host = "desktop-settings.invalid";
        const string Address = "https://" + Host + "/index.html";
        readonly WebView2 view = new WebView2();
        readonly Func<string, object, Task<object>> call;
        readonly WindowFrame frame;
        readonly TrayApp host;
        Region viewClip;
        Rectangle caption;
        string lastWindow;
        bool committed;
        bool loaded;
        bool learningDictationKey;
        bool dark;
        // The page's ground (--desk), as the page reports it; until then, the theme's default.
        Color? desk;
        bool translucent;
        bool activeWindow;
        // The page's caption buttons (preferences.window.captionButtons "page"), read when the window opens.
        readonly bool pageButtonsChosen;
        string section = "home";
        public CoreWebView2 Browser { get { return view.CoreWebView2; } }
        internal bool LearningDictationKey { get { return loaded && learningDictationKey && ContainsFocus; } }

        public ShellSettings(TrayApp host, Icon icon, Func<string, object, Task<object>> call)
        {
            // The frame is set when the window is created, so it never first shows a System title bar.
            this.host = host;
            this.call = call;
            Text = "Desktop Settings — Pi Pocket";
            Icon = icon;
            Size = new Size(930, 710);
            MinimumSize = new Size(490, 500);
            StartPosition = FormStartPosition.CenterScreen;
            frame = new WindowFrame(this);
            pageButtonsChosen = host.WindowPrefs.captionButtons != "system";
            Controls.Add(view);
            HandleCreated += delegate { ApplyWindowPreferences(); };
            Resize += delegate { LayoutFrame(); };
            DpiChanged += delegate { LayoutFrame(); };
            Deactivate += delegate { learningDictationKey = false; activeWindow = false; LayoutFrame(); };
            Activated += delegate { activeWindow = true; LayoutFrame(); };
            view.KeyDown += delegate (object sender, KeyEventArgs args)
            {
                int step = TrayApp.HistoryArrow(args.KeyData);
                if (step == 0) { return; }
                args.SuppressKeyPress = true;
                BeginInvoke((MethodInvoker)delegate { host.NavigateHistory(this, step > 0); });
            };
        }

        protected override bool ProcessCmdKey(ref Message message, Keys key)
        {
            int step = TrayApp.HistoryArrow(key);
            if (step == 0) { return base.ProcessCmdKey(ref message, key); }
            host.NavigateHistory(this, step > 0);
            return true;
        }

        public async Task Initialize(string assets)
        {
            await host.InitializeWebView(view, ShellWebProfile.Settings);
            if (IsDisposed) { return; }
            try { Configure(host, assets); }
            catch (Exception error)
            {
                host.ReportWebViewFailure(ShellWebProfile.Settings, "bundled page", error);
                throw;
            }
        }

        void Configure(TrayApp host, string assets)
        {
            CoreWebView2 core = Browser;
            view.AllowExternalDrop = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultScriptDialogsEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.SetVirtualHostNameToFolderMapping(Host, assets, CoreWebView2HostResourceAccessKind.Deny);
            core.NavigationStarting += delegate (object sender, CoreWebView2NavigationStartingEventArgs e)
            {
                e.Cancel = e.Uri != Address;
                if (!e.Cancel)
                {
                    committed = loaded = learningDictationKey = false;
                    // DWM draws the caption buttons again until the new page has loaded.
                    ApplyWindowPreferences();
                }
            };
            core.ContentLoading += delegate (object sender, CoreWebView2ContentLoadingEventArgs e)
            {
                committed = !e.IsErrorPage && core.Source == Address;
            };
            core.NavigationCompleted += delegate (object sender, CoreWebView2NavigationCompletedEventArgs e)
            {
                loaded = committed && e.IsSuccess;
                host.WriteWebViewLog(loaded ? "The bundled Desktop Settings page loaded." :
                    "The bundled Desktop Settings page did not load: " + e.WebErrorStatus + ".");
                SelectSection(section);
                lastWindow = null;
                ApplyWindowPreferences();
            };
            core.FrameNavigationStarting += delegate (object sender, CoreWebView2NavigationStartingEventArgs e) { e.Cancel = true; };
            core.NewWindowRequested += delegate (object sender, CoreWebView2NewWindowRequestedEventArgs e) { e.Handled = true; };
            core.DownloadStarting += delegate (object sender, CoreWebView2DownloadStartingEventArgs e) { e.Cancel = true; };
            core.PermissionRequested += delegate (object sender, CoreWebView2PermissionRequestedEventArgs e) { e.State = CoreWebView2PermissionState.Deny; };
            core.WebMessageReceived += Receive;
            core.Navigate(Address);
        }

        public void ShowInFront()
        {
            Show();
            if (WindowState == FormWindowState.Minimized) { WindowState = FormWindowState.Normal; }
            Activate();
        }

        public void SelectSection(string next)
        {
            section = next ?? section;
            if (loaded) { Send(new { v = 1, type = "section", section = section }); }
        }

        public void UpdateState(object state)
        {
            Send(new { v = 1, type = "state", state = state });
            ApplyWindowPreferences();
        }

        // The same title bar and see-through background as the Pi Pocket window. This page is always Pi Pocket's own,
        // so it needs no page handshake: it clears its grounds when the "window" packet says glass.
        internal void ApplyWindowPreferences()
        {
            if (!IsHandleCreated || IsDisposed || Disposing) { return; }
            WindowPreferences prefs = host.WindowPrefs;
            frame.SetSeamless(prefs.titleBar == "seamless" && WindowFrame.AllowsSeamless);
            // The page draws the caption buttons once it has loaded; until then, DWM draws them.
            // A screen reader, or no click hook, keeps Windows' own buttons (WindowFrame.PageButtonsUsable).
            frame.SetPageButtons(pageButtonsChosen && WindowFrame.PageButtonsUsable && frame.Seamless && loaded);
            caption = frame.Seamless ? frame.CaptionBounds() : Rectangle.Empty;
            frame.SetDark(dark);
            bool wanted = prefs.seeThrough && WindowFrame.Unavailable() == null;
            translucent = frame.Apply(wanted ? WindowFrame.Material(prefs.material) : WindowFrame.None, caption);
            // The page paints its own ground when it is not see-through; until it reports it, match the theme
            // (settings.css: Tokyo Night and Tokyo Night Day).
            Color ground = desk ?? (dark ? Color.FromArgb(0x0e, 0x0e, 0x14) : Color.FromArgb(0xe1, 0xe2, 0xe7));
            view.DefaultBackgroundColor = translucent ? Color.Transparent : ground;
            // A Form cannot take a transparent BackColor; OnPaintBackground clears it when see-through.
            BackColor = frame.Seamless ? Color.Black : ground;
            // DWM's own buttons over the loaded page: the band under them is painted in the page's ground.
            band = frame.Seamless && loaded && !frame.PageButtons && !SystemInformation.HighContrast ? (Color?)ground : null;
            LayoutFrame();
        }

        void LayoutFrame()
        {
            if (!IsHandleCreated || IsDisposed || Disposing) { return; }
            if (frame.Seamless) { caption = frame.CaptionBounds(); }
            // Maximized, the client area starts above the screen; the page starts at the screen's top.
            int top = frame.OffscreenTop;
            view.SetBounds(0, top, ClientSize.Width, Math.Max(0, ClientSize.Height - top));
            Region clip = frame.Seamless ? frame.ClientClip(view, caption) : null;
            view.Region = clip;
            if (viewClip != null) { viewClip.Dispose(); }
            viewClip = clip;
            Invalidate();

            double scale = frame.Dpi / 96.0;
            string next = ShellWire.Serializer().Serialize(new {
                side = frame.Seamless ? "right" : "none",
                width = frame.Seamless ? (int)Math.Ceiling((ClientSize.Width - caption.Left) / scale) : 0,
                height = frame.Seamless ? (int)Math.Ceiling((caption.Bottom - top) / scale) : 0,
                glass = translucent,
                tint = host.WindowPrefs.opacity,
                // The page draws the caption buttons: which ones (maximize or restore), and dimmed while inactive.
                buttons = frame.Seamless && frame.PageButtons,
                maximized = WindowState == FormWindowState.Maximized,
                active = activeWindow,
            });
            if (next != lastWindow && loaded)
            {
                lastWindow = next;
                Send(new { v = 1, type = "window", window = ShellWire.Serializer().DeserializeObject(next) });
            }
        }

        protected override void OnPaintBackground(PaintEventArgs args)
        {
            if (!translucent) { base.OnPaintBackground(args); }
            // The backing surface must have zero alpha where the material shows.
            else { args.Graphics.Clear(Color.FromArgb(0)); }
            if (band.HasValue && !caption.IsEmpty)
            {
                frame.PaintBand(args.Graphics, Rectangle.FromLTRB(caption.Left, 0, ClientSize.Width, caption.Bottom), band.Value,
                    translucent ? host.WindowPrefs.opacity : 100);
            }
        }

        Color? band;

        // Without WS_SYSMENU (the page draws the buttons), WinForms must not put it back when it rewrites the style.
        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams parameters = base.CreateParams;
                if (frame != null) { parameters.Style = frame.StyleFor(parameters.Style); }
                return parameters;
            }
        }

        protected override void WndProc(ref Message message)
        {
            // Alt+Space: without WS_SYSMENU, the window shows its own window menu.
            if (message.Msg == 0x0112 && (message.WParam.ToInt64() & 0xfff0) == 0xf100 && message.LParam == new IntPtr(' ') &&
                frame.ShowSystemMenu()) { return; }
            // The page covers the whole client area; only DWM's caption buttons and the top resize edge are frame.
            if (frame.HandleMessage(ref message, p => false)) { return; }
            if (host != null && host.HandleHistoryMessage(this, ref message)) { return; }
            base.WndProc(ref message);
            if ((message.Msg == 0x001a || message.Msg == 0x031e) && IsHandleCreated && !Disposing && !IsDisposed)
            {
                // WM_SETTINGCHANGE / WM_DWMCOMPOSITIONCHANGED: also report the effect when no page window is open.
                BeginInvoke((MethodInvoker)delegate { if (!IsDisposed) { host.RefreshWindowPlatform(); } });
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && viewClip != null) { viewClip.Dispose(); viewClip = null; }
            base.Dispose(disposing);
        }

        // Window messages from the page: its theme for the caption buttons, and a press on an empty bar to move
        // the window. They carry no request id and get no answer.
        bool WindowMessage(Dictionary<string, object> packet)
        {
            string type = ShellWire.Text(packet, "type");
            if (type == "chrome")
            {
                bool next = ShellWire.Flag(packet, "dark");
                Color? ground = PocketWindow.ReadColor(ShellWire.Text(packet, "desk"));
                if (next != dark || ground != desk)
                {
                    dark = next;
                    desk = ground;
                    ApplyWindowPreferences();
                }
                return true;
            }
            if (type == "drag")
            {
                object x = ShellWire.Get(packet, "x"), y = ShellWire.Get(packet, "y"), clicks = ShellWire.Get(packet, "clicks");
                if (x is int && y is int && clicks is int) { frame.DragFromPage(view, view.ZoomFactor, (int)x, (int)y, (int)clicks); }
                return true;
            }
            if (type == "caption")
            {
                // A click on a caption button the page draws: minimize, maximize, restore or close.
                frame.PageCaption(ShellWire.Text(packet, "action"));
                return true;
            }
            return false;
        }

        async void Receive(object sender, CoreWebView2WebMessageReceivedEventArgs args)
        {
            if (!committed || args.Source != Address || Browser.Source != Address ||
                Encoding.UTF8.GetByteCount(args.WebMessageAsJson) > ShellWire.MaxBytes) { return; }
            Dictionary<string, object> packet;

            try { packet = ShellWire.Serializer().Deserialize<Dictionary<string, object>>(args.WebMessageAsJson); }
            catch (ArgumentException) { return; }
            catch (InvalidOperationException) { return; }
            if (packet == null || ShellWire.Number(packet, "v") != 1 || WindowMessage(packet)) { return; }
            if (ShellWire.Text(packet, "type") == "dictationRecorder")
            {
                learningDictationKey = loaded && ContainsFocus && ShellWire.Flag(packet, "active");
                return;
            }
            int id = ShellWire.Number(packet, "id");
            string command = ShellWire.Text(packet, "command");

            if (id <= 0 || ShellWire.Number(packet, "v") != 1 ||
                !new[] { "getState", "subscribe", "action", "patchPreferences" }.ContainsCommand(command)) { return; }
            try
            {
                object result = await call(command, ShellWire.Get(packet, "value"));
                Send(new { v = 1, type = "result", id = id, ok = true, value = result });
            }
            catch (InvalidOperationException error)
            {
                Send(new { v = 1, type = "result", id = id, ok = false, error = new { message = error.Message } });
            }
        }

        void Send(object packet)
        {
            if (committed && !IsDisposed && Browser != null && Browser.Source == Address)
            {
                Browser.PostWebMessageAsJson(ShellWire.Serializer().Serialize(packet));
            }
        }
    }

    static class ShellSettingsCommands
    {
        public static bool ContainsCommand(this string[] commands, string command)
        {
            return Array.IndexOf(commands, command) >= 0;
        }
    }
}
