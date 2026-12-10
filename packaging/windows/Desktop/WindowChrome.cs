using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;

namespace PiPocket
{
    sealed partial class PocketWindow
    {
        readonly string windowKey = Guid.NewGuid().ToString("N");
        WindowDownloads downloads;
        WindowFrame frame;
        bool pageChrome, seamless, translucent, fullScreen;
        Rectangle caption;
        Rectangle restoredBounds;
        FormWindowState restoredState;
        Region viewClip;
        string lastGeometry;
        Color? desk, panel, text, accent;
        bool dark;
        internal string EffectStatus { get; private set; }

        async System.Threading.Tasks.Task InitializeChrome(CoreWebView2Environment environment)
        {
            downloads = new WindowDownloads(this, origin, basePath, host.DownloadNotice);
            Browser.DownloadStarting += downloads.Start;
            Browser.WebResourceResponseReceived += downloads.ReceivedResponse;
            AddPageContextMenu(environment);
            SeedWindowPalette();
            view.ZoomFactorChanged += delegate { LayoutChrome(); };
            Browser.Settings.IsZoomControlEnabled = true;
            ApplyWindowPreferences();

            if (!bridgeEnabled && !host.PageDownloadVerified) { return; }
            Browser.WebMessageReceived += ReceiveWindowMessage;
            // Embedded with the installer, not fetched or evaluated from the server.
            using (Stream code = typeof(PocketWindow).Assembly.GetManifestResourceStream("PiPocket.Window.js"))
            using (var reader = new StreamReader(code))
            {
                await Browser.AddScriptToExecuteOnDocumentCreatedAsync(reader.ReadToEnd().Trim().TrimEnd(';') + "(" + json.Serialize(origin) +
                    "," + json.Serialize(windowKey) + "," + (bridgeEnabled ? GeometryJson() : "null") +
                    ", (message) => window.chrome.webview.postMessage(message)," +
                    json.Serialize(host.PageDownloadVerified ? basePath : null) + ");");
            }
        }

        void ReceiveWindowMessage(object sender, CoreWebView2WebMessageReceivedEventArgs args)
        {
            // This listener owns only the window script. Page bridge messages use a different key and handler.
            if (!committed || generation != host.PageGeneration || IsDisposed || Disposing ||
                !IsServerAddress(args.Source, origin) || !IsServerAddress(Browser.Source, origin)) { return; }
            Dictionary<string, object> message;
            try { message = json.Deserialize<Dictionary<string, object>>(args.WebMessageAsJson); }
            catch (ArgumentException) { return; }
            catch (InvalidOperationException) { return; }
            if (message == null || BridgeProtocol.Text(message, "key", 32) != windowKey) { return; }
            string type = BridgeProtocol.Text(message, "type", 16);
            if (type == "download-link")
            {
                if (host.PageDownloadVerified && args.Source == Browser.Source &&
                    BridgeProtocol.IsPage(new Uri(args.Source).AbsolutePath, basePath))
                {
                    downloads.LinkActivated(BridgeProtocol.Text(message, "url", 8192));
                }
            }
            else if (bridgeEnabled) { WindowMessage(type, message); }
        }

        void ResetWindowPage()
        {
            if (!pageChrome) { return; }
            pageChrome = false;
            lastGeometry = null;
            LayoutChrome();
        }

        internal void ApplyWindowPreferences()
        {
            if (Browser != null) { Browser.Settings.AreDevToolsEnabled = host.NativeDeveloperTools; }
            LayoutChrome();
        }

        // The palette fields a page sends (window/host.js): four colors, then optional control colors.
        static readonly string[] PaletteFields = {
            "background", "panel", "text", "accent",
            "body", "muted", "card", "card2", "raised", "accentFill", "accentInk", "focusRing",
        };

        void ApplyPalette(System.Collections.Generic.Dictionary<string, object> message)
        {
            Color? newDesk = ReadColor(BridgeProtocol.Text(message, "background", 7));
            Color? newPanel = ReadColor(BridgeProtocol.Text(message, "panel", 7));
            Color? newText = ReadColor(BridgeProtocol.Text(message, "text", 7));
            Color? newAccent = ReadColor(BridgeProtocol.Text(message, "accent", 7));
            object mode;
            if (!newDesk.HasValue || !newPanel.HasValue || !newText.HasValue || !newAccent.HasValue ||
                !message.TryGetValue("dark", out mode) || !(mode is bool)) { return; }
            desk = newDesk;
            panel = newPanel;
            text = newText;
            accent = newAccent;
            dark = (bool)mode;
            // The controller checks every color again; Desktop Settings draws its controls with them.
            var palette = new Dictionary<string, object> { { "dark", dark } };
            foreach (string field in PaletteFields)
            {
                string value = BridgeProtocol.Text(message, field, 7);
                if (value != null && ReadColor(value).HasValue) { palette[field] = value; }
            }
            host.ReportWindowTheme(this, palette);
            LayoutChrome();
        }

        internal static Color? ReadColor(string value)
        {
            int rgb;
            if (value == null || value.Length != 7 || value[0] != '#' || !int.TryParse(value.Substring(1),
                System.Globalization.NumberStyles.AllowHexSpecifier, System.Globalization.CultureInfo.InvariantCulture, out rgb)) { return null; }
            return Color.FromArgb(unchecked((int)0xff000000) | rgb);
        }

        void WindowMessage(string type, System.Collections.Generic.Dictionary<string, object> message)
        {
            switch (type)
            {
                case "ready":
                    pageChrome = true;
                    lastGeometry = null;
                    LayoutChrome();
                    break;
                case "theme":
                    if (pageChrome) { ApplyPalette(message); }
                    break;
                case "drag":
                    if (pageChrome && seamless) { DragFromPage(message); }
                    break;
                case "caption":
                    // A click on a caption button the page draws: minimize, maximize, restore or close.
                    if (pageChrome) { frame.PageCaption(BridgeProtocol.Text(message, "action", 16)); }
                    break;
                case "context":
                    // WebView2 supplies the page's normal context menu, including the app item.
                    break;
            }
        }

        string GeometryJson()
        {
            double scale = Dpi / 96.0 * (Browser == null ? 1 : view.ZoomFactor);
            bool overlay = seamless && !caption.IsEmpty && !desktopMenu.Visible && !shellStrip.Visible;
            return json.Serialize(new {
                side = overlay ? "right" : "none",
                width = overlay ? Math.Ceiling((ClientSize.Width - caption.Left) / scale) : 0,
                height = overlay ? Math.Ceiling((caption.Bottom - view.Top) / scale) : 0,
                tint = translucent ? (int?)host.WindowPrefs.opacity : null,
                // The page draws the caption buttons: which ones (maximize or restore), and dimmed while inactive.
                buttons = overlay && frame.PageButtons,
                maximized = WindowState == FormWindowState.Maximized,
                active = activeWindow,
            });
        }

        int Dpi { get { return frame.Dpi; } }

        void LayoutChrome()
        {
            if (!IsHandleCreated || IsDisposed || Disposing || desktopMenu == null) { return; }
            bool accessible = SystemInformation.HighContrast;
            seamless = !fullScreen && host.WindowPrefs.titleBar == "seamless" && WindowFrame.AllowsSeamless;
            frame.SetSeamless(seamless);
            bool showMenu = !fullScreen && (host.NativeShowMenuBar || altMenu);
            bool showNotice = !fullScreen && remoteNotice.Text.Length > 0;
            // The page draws the caption buttons only when it reaches the top of the window: a ready Pi Pocket page,
            // with no menu bar or notice above it. Until then, and for any other page, DWM draws them.
            // A screen reader, or no click hook, keeps Windows' own buttons (WindowFrame.PageButtonsUsable).
            frame.SetPageButtons(pageButtonsChosen && WindowFrame.PageButtonsUsable && seamless && pageChrome && !showMenu && !showNotice);
            caption = seamless ? frame.CaptionBounds() : Rectangle.Empty;
            frame.SetDark(dark);

            // See-through does not depend on the title bar: with the System title bar, the material also shows
            // under the caption. It needs a Pi Pocket page, which clears its own background.
            string unavailable = WindowFrame.Unavailable();
            int material = WindowFrame.Material(host.WindowPrefs.material);
            bool wanted = unavailable == null && !fullScreen && pageChrome && host.WindowPrefs.seeThrough;
            translucent = frame.Apply(wanted ? material : WindowFrame.None, caption);
            EffectStatus = unavailable ?? (fullScreen ? "full-screen" : !pageChrome ? "page" : wanted && !translucent ? "unsupported" :
                material == WindowFrame.Blur ? "basic-blur" : "available");
            host.ReportWindowEffect(this, EffectStatus);

            Color? ground = seamless && pageChrome ? desk : panel;
            frame.SetCaptionColors(!translucent && !accessible && ground.HasValue ? WindowFrame.ColorRef(ground.Value) : -1,
                !accessible && text.HasValue ? WindowFrame.ColorRef(text.Value) : -1);
            Color surface = !accessible ? ground ?? SystemColors.Window : SystemColors.Window;
            // Keep the normal caption extension black. A material uses the alpha-clear paint path below.
            BackColor = seamless ? Color.Black : surface;
            view.DefaultBackgroundColor = translucent ? Color.Transparent : surface;
            // DWM's own buttons over a ready page: the band under them is painted in the page's ground (PaintBand).
            band = seamless && pageChrome && !frame.PageButtons && !accessible && ground.HasValue ? ground : null;
            desktopMenu.Visible = showMenu;
            shellStrip.Visible = showNotice;
            // Maximized, the client area starts above the screen; the page starts at the screen's top.
            int top = !pageChrome || showMenu || showNotice ? Math.Max(frame.OffscreenTop, caption.Bottom) : frame.OffscreenTop;
            if (showMenu)
            {
                desktopMenu.SetBounds(0, top, ClientSize.Width, desktopMenu.PreferredSize.Height);
                top += desktopMenu.Height;
            }
            if (showNotice)
            {
                shellStrip.SetBounds(0, top, ClientSize.Width, shellStrip.PreferredSize.Height);
                top += shellStrip.Height;
            }
            view.SetBounds(0, top, ClientSize.Width, Math.Max(0, ClientSize.Height - top));

            // A child HWND would otherwise cover (and receive input over) the OS-owned caption buttons.
            Region clip = top < caption.Bottom && seamless ? frame.ClientClip(view, caption) : null;
            view.Region = clip;
            if (viewClip != null) { viewClip.Dispose(); }
            viewClip = clip;
            Invalidate();

            if (pageChrome && Browser != null)
            {
                string state = GeometryJson();
                if (state != lastGeometry)
                {
                    lastGeometry = state;
                    SendGeometry(state);
                }
            }
        }

        protected override void OnPaintBackground(PaintEventArgs args)
        {
            if (!translucent) { base.OnPaintBackground(args); }
            else
            {
                // The WebView2 background is clear; the backing surface must also have zero alpha.
                // Do not let the default WinForms brush put an opaque black fill over the DWM sheet.
                args.Graphics.Clear(Color.FromArgb(0));
            }
            if (band.HasValue && !caption.IsEmpty)
            {
                frame.PaintBand(args.Graphics, Rectangle.FromLTRB(caption.Left, 0, ClientSize.Width, caption.Bottom), band.Value,
                    translucent ? host.WindowPrefs.opacity : 100);
            }
        }

        // The page's caption buttons (preferences.window.captionButtons "page"), read when the window opens.
        readonly bool pageButtonsChosen;
        Color? band;
        bool activeWindow;

        protected override void OnActivated(EventArgs args)
        {
            activeWindow = true;
            base.OnActivated(args);
            LayoutChrome();
        }

        protected override void OnDeactivate(EventArgs args)
        {
            activeWindow = false;
            base.OnDeactivate(args);
            LayoutChrome();
        }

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

        internal bool IsForeground { get { return IsHandleCreated && WindowFrame.IsForeground(Handle); } }

        async void SendGeometry(string state)
        {
            try { await Browser.ExecuteScriptAsync("window.__piPocketWindow?.update(" + state + ")"); }
            catch (InvalidOperationException) { /* The view is closing. */ }
            catch (COMException) { /* A document was replaced. */ }
        }

        void DragFromPage(System.Collections.Generic.Dictionary<string, object> message)
        {
            object x, y, count;
            if (message.TryGetValue("x", out x) && x is int && message.TryGetValue("y", out y) && y is int &&
                message.TryGetValue("clicks", out count) && count is int)
            {
                frame.DragFromPage(view, view.ZoomFactor, (int)x, (int)y, (int)count);
            }
        }

        bool HandleChrome(ref Message message)
        {
            // Alt+Space: without WS_SYSMENU, the window shows its own window menu.
            if (message.Msg == 0x0112 && (message.WParam.ToInt64() & 0xfff0) == 0xf100 && message.LParam == new IntPtr(' ') &&
                frame.ShowSystemMenu()) { return true; }
            // Under the caption, outside the buttons, a page that is not ready leaves a native band to drag.
            return frame.HandleMessage(ref message, p => p.Y >= 0 && p.Y < view.Top && !caption.Contains(p));
        }

        public void ToggleFullScreen()
        {
            if (!fullScreen)
            {
                restoredBounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
                restoredState = WindowState;
                fullScreen = true;
                WindowState = FormWindowState.Normal;
                FormBorderStyle = FormBorderStyle.None;
                Bounds = Screen.FromHandle(Handle).Bounds;
            }
            else
            {
                fullScreen = false;
                FormBorderStyle = FormBorderStyle.Sizable;
                Bounds = restoredBounds;
                WindowState = restoredState;
            }
            LayoutChrome();
        }

        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr hwnd, int msg, IntPtr wp, IntPtr lp);
    }
}
