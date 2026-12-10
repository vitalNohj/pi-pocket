using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;

namespace PiPocket
{
    // The Win32 frame of the Pi Pocket and Desktop Settings windows. Seamless: the page reaches the top edge, and
    // DWM draws and hit-tests the caption buttons over it. See-through: a system material under a clear page.
    internal sealed class WindowFrame
    {
        // DWMWA_SYSTEMBACKDROP_TYPE values, then the Windows 10 blur and a clear window for the installer test.
        internal const int None = 1, Mica = 2, Acrylic = 3, Blur = 100, Clear = 101;
        const int Unset = 0;
        const int BackdropAttribute = 38;
        const uint FrameChanged = 0x0037; // SWP_FRAMECHANGED | NOMOVE | NOSIZE | NOZORDER | NOACTIVATE
        readonly Form form;
        // Nothing written yet: the first Apply always sets DWMWA_SYSTEMBACKDROP_TYPE, also to None.
        int applied = Unset;
        int extension = int.MinValue;

        internal WindowFrame(Form form)
        {
            this.form = form;
            // A new HWND has no material and no frame extension.
            form.HandleCreated += delegate { applied = Unset; extension = int.MinValue; };
        }

        internal bool Seamless { get; private set; }

        // The page draws minimize, maximize and close (preferences.window.captionButtons "page"): the window has no
        // WS_SYSMENU, so DWM draws no buttons and no band of its own, and the page reaches under them. The window
        // keeps WS_MINIMIZEBOX and WS_MAXIMIZEBOX for the taskbar, Win+arrow keys and edge snap (Firefox does the
        // same for its Mica title bar). A form's CreateParams must drop WS_SYSMENU while this is on, so WinForms
        // does not put it back when it rewrites the style.
        internal bool PageButtons { get; private set; }
        const int SystemMenuStyle = 0x00080000; // WS_SYSMENU

        internal int StyleFor(int style) { return PageButtons ? style & ~SystemMenuStyle : style; }

        internal bool SetPageButtons(bool next)
        {
            if (next == PageButtons) { return false; }
            PageButtons = next;
            if (!form.IsHandleCreated) { return true; }
            IntPtr hwnd = form.Handle;
            int style = GetWindowLong(hwnd, -16); // GWL_STYLE
            SetWindowLong(hwnd, -16, next ? style & ~SystemMenuStyle : style | SystemMenuStyle);
            SetWindowPos(hwnd, IntPtr.Zero, 0, 0, 0, 0, FrameChanged);
            // With WS_SYSMENU back, Windows shows no title bar icon until the window sets it again (Firefox bug 1935542).
            if (!next && form.Icon != null)
            {
                SendMessage(hwnd, 0x0080, IntPtr.Zero, form.Icon.Handle); // WM_SETICON, ICON_SMALL
                SendMessage(hwnd, 0x0080, new IntPtr(1), form.Icon.Handle); // ICON_BIG
            }
            return true;
        }

        // Where the page draws its caption buttons: three 46 x 32 buttons at the top right, as Windows 11 sizes its own.
        internal Rectangle PageButtonBounds()
        {
            int width = 138 * Dpi / 96, height = 32 * Dpi / 96;
            return new Rectangle(Math.Max(0, form.ClientSize.Width - width), OffscreenTop, width, height);
        }

        // The last left press and release anywhere on the screen, in physical screen pixels, as the app's low-level
        // mouse hook saw them (WindowHistoryButtons in ShellHost.cs). Only the UI thread writes and reads them.
        // Each also keeps the window it went to: the top-level window under the pointer.
        static Point leftDown, leftUp;
        static IntPtr leftDownWindow, leftUpWindow;
        static int leftUpTick;
        static bool leftClick;

        // The hook is installed and records clicks. Without it no page-drawn button could act, so the windows keep
        // Windows' own buttons.
        internal static bool ClicksRecorded { get; set; }
        // When the hook last saw any mouse input; it sees every move, so it is recent while the hook works.
        static int mouseTick;
        // Windows removed the hook (it does so, silently, when a hook takes too long): the windows lay out again.
        internal static event Action ClicksLost;

        internal static void RecordMouse() { mouseTick = Environment.TickCount; }

        internal static void RecordLeftButton(bool down, Point screen, IntPtr window)
        {
            if (down) { leftDown = screen; leftDownWindow = window; leftClick = false; }
            else { leftUp = screen; leftUpWindow = window; leftUpTick = Environment.TickCount; leftClick = true; }
        }

        // A click on a caption button the page draws. The page's word is not enough: the host must have seen a real
        // left press and release on that same button just before, and one click moves the window once. A script, a
        // pointer that only rests there, or a click on another button asks for nothing.
        internal bool PageCaption(string action)
        {
            if (!PageButtons || !Seamless || GetForegroundWindow() != form.Handle) { return false; }
            bool zoomed = IsZoomed(form.Handle);
            int index = action == "minimize" ? 0 : action == (zoomed ? "restore" : "maximize") ? 1 : action == "close" ? 2 : -1;
            if (index < 0) { return false; }
            // The page saw a real click, but the hook saw no mouse input at all for 2 seconds: Windows removed it.
            // Give the buttons back to Windows. The page's word alone still moves nothing.
            if (ClicksRecorded && unchecked(Environment.TickCount - mouseTick) > 2000)
            {
                ClicksRecorded = false;
                if (ClicksLost != null) { form.BeginInvoke(ClicksLost); }
                return false;
            }
            if (!leftClick || unchecked(Environment.TickCount - leftUpTick) > 1000 ||
                leftDownWindow != form.Handle || leftUpWindow != form.Handle) { return false; }
            Rectangle buttons = PageButtonBounds();
            int left = buttons.Left + buttons.Width * index / 3, right = buttons.Left + buttons.Width * (index + 1) / 3;
            Rectangle button = Rectangle.FromLTRB(left, buttons.Top, right, buttons.Bottom);
            if (!button.Contains(form.PointToClient(leftDown)) || !button.Contains(form.PointToClient(leftUp))) { return false; }
            leftClick = false;
            int command = index == 0 ? 0xF020 : index == 2 ? 0xF060 : zoomed ? 0xF120 : 0xF030;
            PostMessage(form.Handle, 0x0112, new IntPtr(command), IntPtr.Zero); // WM_SYSCOMMAND
            return true;
        }

        // A screen reader is running (SPI_GETSCREENREADER): it finds and invokes the window's buttons without the
        // pointer, so Windows must draw them. WM_SETTINGCHANGE announces a change; the windows lay out again then.
        // The page may draw the caption buttons: they can act (ClicksRecorded), and no screen reader needs Windows'.
        internal static bool PageButtonsUsable { get { return ClicksRecorded && !ScreenReader; } }

        internal static bool ScreenReader
        {
            get
            {
                int on = 0;
                return SystemParametersInfo(0x0046, 0, ref on, 0) && on != 0;
            }
        }

        // Without WS_SYSMENU, Windows shows no window menu for Alt+Space: show it at the window's top left.
        internal bool ShowSystemMenu()
        {
            if (!PageButtons) { return false; }
            IntPtr hwnd = form.Handle;
            IntPtr menu = GetSystemMenu(hwnd, false);
            if (menu == IntPtr.Zero) { return false; }
            bool zoomed = IsZoomed(hwnd), iconic = IsIconic(hwnd);
            EnableMenuItem(menu, 0xF120, !zoomed && !iconic ? 1u : 0u); // SC_RESTORE; MF_GRAYED = 1
            EnableMenuItem(menu, 0xF010, zoomed ? 1u : 0u); // SC_MOVE
            EnableMenuItem(menu, 0xF000, zoomed ? 1u : 0u); // SC_SIZE
            EnableMenuItem(menu, 0xF020, iconic ? 1u : 0u); // SC_MINIMIZE
            EnableMenuItem(menu, 0xF030, zoomed ? 1u : 0u); // SC_MAXIMIZE
            Point corner = form.PointToScreen(new Point(0, OffscreenTop));
            int command = TrackPopupMenu(menu, 0x0100 | 0x0002, corner.X, corner.Y, 0, hwnd, IntPtr.Zero); // RETURNCMD | RIGHTBUTTON
            if (command != 0) { PostMessage(hwnd, 0x0112, new IntPtr(command), IntPtr.Zero); }
            return true;
        }
        internal int Dpi { get { return form.IsHandleCreated ? Math.Max(96, (int)GetDpiForWindow(form.Handle)) : 96; } }
        internal int TopResize { get { return Math.Max(1, Dpi / 32); } }
        internal int FrameThickness(int metric) { return GetSystemMetricsForDpi(metric, (uint)Dpi) + GetSystemMetricsForDpi(92, (uint)Dpi); }

        // Maximized, Windows puts the window's top frame above the screen, and the seamless client area keeps it (see
        // WM_NCCALCSIZE): the rows of the client area above the screen, where the page must not start.
        internal int OffscreenTop
        {
            get { return Seamless && form.IsHandleCreated && IsZoomed(form.Handle) ? FrameThickness(33) : 0; }
        }

        // The frame that DWM paints under the caption buttons: at least the caption height.
        internal int Extension(Rectangle caption)
        {
            return Seamless ? Math.Max(caption.Bottom, GetSystemMetricsForDpi(4, (uint)Dpi) + FrameThickness(33)) : 0;
        }

        internal static bool Composed
        {
            get
            {
                bool enabled;
                return DwmIsCompositionEnabled(out enabled) == 0 && enabled;
            }
        }

        // The seamless frame needs DWM to draw the caption buttons. High contrast keeps the system title bar.
        internal static bool AllowsSeamless { get { return Composed && !SystemInformation.HighContrast; } }

        internal bool SetSeamless(bool next)
        {
            if (next == Seamless) { return false; }
            Seamless = next;
            if (form.IsHandleCreated) { SetWindowPos(form.Handle, IntPtr.Zero, 0, 0, 0, 0, FrameChanged); }
            return true;
        }

        // Why See-through cannot show now, or null when it can. Windows can change each of these while the app runs.
        internal static string Unavailable()
        {
            if (SystemInformation.HighContrast) { return "high-contrast"; }
            if (SystemInformation.TerminalServerSession) { return "remote-desktop"; }
            if (Build < 10240 || !Composed) { return "unsupported"; }
            if (!TransparencyEffectsEnabled()) { return "effects-off"; }
            return null;
        }

        // What a window that shows a Pi Pocket page reports for See-through.
        internal static string Status(string choice)
        {
            return Unavailable() ?? (Material(choice) == Blur ? "basic-blur" : "available");
        }

        static int Build { get { return Environment.OSVersion.Version.Major >= 10 ? Environment.OSVersion.Version.Build : 0; } }

        // Mica and Acrylic for apps start in Windows 11 22H2. Before it, the Blur choice gets the Windows blur.
        internal static int Material(string choice)
        {
#if DESKTOP_RECOVERY_SMOKE
            // The installer test proves that the page is see-through on a runner whose DWM draws Acrylic and Mica
            // as a solid fallback: Clear shows the desktop without a material.
            if (!string.IsNullOrEmpty(Environment.GetEnvironmentVariable("PI_POCKET_DESKTOP_STATE")))
            {
                string test = Environment.GetEnvironmentVariable("PI_POCKET_WINDOW_BACKDROP");
                if (test == "clear") { return Clear; }
                if (test == "blur") { return Blur; }
            }
#endif
            if (Build < 22621) { return Blur; }
            return choice == "mica" ? Mica : Acrylic;
        }

        static bool TransparencyEffectsEnabled()
        {
            using (RegistryKey key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"))
            {
                return key == null || !Equals(key.GetValue("EnableTransparency"), 0);
            }
        }

        // Returns whether the client area is see-through. The material changes only when the choice changes,
        // so a resize does not flash it off and on.
        internal bool Apply(int material, Rectangle caption)
        {
            IntPtr hwnd = form.Handle;
            if (material != applied)
            {
                // Remove the previous material first, even if only part of it applied.
                if ((applied == Mica || applied == Acrylic) && material != None)
                {
                    int none = None;
                    DwmSetWindowAttribute(hwnd, BackdropAttribute, ref none, 4);
                }
                if (applied == Blur) { SetAccent(hwnd, 0, 0); }
                if (applied == Clear) { SetClear(hwnd, false); }
                applied = None;
                int kind = material;
                bool ok = material == Mica || material == Acrylic || material == None ?
                    DwmSetWindowAttribute(hwnd, BackdropAttribute, ref kind, 4) == 0 || material == None :
                    material == Blur ? SetAccent(hwnd, 3, 0) : // ACCENT_ENABLE_BLURBEHIND
                    material == Clear && SetClear(hwnd, true);
                if (ok) { applied = material; }
            }

            // The material shows through the whole client area, where the page is clear. Without one, only the
            // seamless caption band is frame, where DWM draws the caption buttons. Clear shows the desktop itself
            // under the page, so it also keeps the frame to the caption band.
            int next = applied != None && applied != Clear ? -1 : Extension(caption);
            if (next != extension)
            {
                var margins = next < 0 ? new Margins { Left = -1, Right = -1, Top = -1, Bottom = -1 } : new Margins { Top = next };
                if (DwmExtendFrameIntoClientArea(hwnd, ref margins) == 0) { extension = next; }
            }
            return applied != None;
        }

        // Dark caption buttons and frame on a dark page. Windows 10 before 20H1 uses attribute 19.
        internal void SetDark(bool dark)
        {
            int value = dark && !SystemInformation.HighContrast ? 1 : 0;
            if (DwmSetWindowAttribute(form.Handle, 20, ref value, 4) != 0) { DwmSetWindowAttribute(form.Handle, 19, ref value, 4); }
        }

        // DWMWA_CAPTION_COLOR and DWMWA_TEXT_COLOR (Windows 11). -1 restores the system color.
        internal void SetCaptionColors(int background, int text)
        {
            DwmSetWindowAttribute(form.Handle, 35, ref background, 4);
            DwmSetWindowAttribute(form.Handle, 36, ref text, 4);
        }

        internal static int ColorRef(Color color) { return color.R | color.G << 8 | color.B << 16; }

        // Where the caption buttons are, in client pixels: the page's, or where DWM draws its own.
        internal Rectangle CaptionBounds()
        {
            if (PageButtons) { return PageButtonBounds(); }
            Rect bounds, window;
            IntPtr hwnd = form.Handle;
            if (DwmGetWindowAttribute(hwnd, 5, out bounds, Marshal.SizeOf(typeof(Rect))) == 0 &&
                bounds.Right > bounds.Left && GetWindowRect(hwnd, out window))
            {
                Point top = form.PointToClient(new Point(window.Left + bounds.Left, window.Top + bounds.Top));
                return Rectangle.FromLTRB(Math.Max(0, top.X), 0, form.ClientSize.Width, Math.Max(1, top.Y + bounds.Bottom - bounds.Top));
            }

            int dpi = Dpi;
            int width = GetSystemMetricsForDpi(30, (uint)dpi) * 3;
            return new Rectangle(Math.Max(0, form.ClientSize.Width - width), 0, width, GetSystemMetricsForDpi(4, (uint)dpi));
        }

        // DWM draws its caption buttons over the extended frame, where GDI writes no alpha: the band would show black.
        // Fill it with the page's ground at the page's own opacity (percent), with real, premultiplied alpha, so the
        // band under the buttons reads as the page (preferences.window.captionButtons "system").
        internal void PaintBand(Graphics graphics, Rectangle band, Color ground, int opacity)
        {
            if (band.Width <= 0 || band.Height <= 0) { return; }
            int alpha = Math.Max(0, Math.Min(255, opacity * 255 / 100));
            IntPtr hdc = graphics.GetHdc();
            try
            {
                var target = new Rect { Left = band.Left, Top = band.Top, Right = band.Right, Bottom = band.Bottom };
                var options = new PaintParams { Size = Marshal.SizeOf(typeof(PaintParams)), Flags = 1 }; // BPPF_ERASE
                IntPtr buffer, dc;
                buffer = BeginBufferedPaint(hdc, ref target, 2, ref options, out dc); // BPBF_TOPDOWNDIB
                if (buffer == IntPtr.Zero) { return; }
                IntPtr brush = CreateSolidBrush(ColorRef(Color.FromArgb(ground.R * alpha / 255, ground.G * alpha / 255, ground.B * alpha / 255)));
                try { FillRect(dc, ref target, brush); }
                finally { DeleteObject(brush); }
                BufferedPaintSetAlpha(buffer, ref target, (byte)alpha);
                EndBufferedPaint(buffer, true);
            }
            finally { graphics.ReleaseHdc(hdc); }
        }

        // A child window clipped this way leaves DWM's caption buttons and the top resize edge to the frame.
        internal Region ClientClip(Control view, Rectangle caption)
        {
            var clip = new Region(view.ClientRectangle);
            // The page's own buttons are the page: only DWM's are cut out.
            if (!PageButtons) { clip.Exclude(new Rectangle(caption.Left - view.Left, caption.Top - view.Top, caption.Width, caption.Height)); }
            if (!IsZoomed(form.Handle)) { clip.Exclude(new Rectangle(0, -view.Top, view.Width, TopResize)); }
            return clip;
        }

        // Move or maximize the window from a press on an empty bar of the page, as from a title bar. The page reports
        // the press; the left button must still be down at the same spot in the foreground window.
        internal void DragFromPage(Control view, double zoom, int x, int y, int clicks)
        {
            if (!Seamless || GetForegroundWindow() != form.Handle || GetAsyncKeyState(1) >= 0) { return; }
            double scale = Dpi / 96.0 * zoom;
            Point point = view.PointToClient(Cursor.Position);
            if (Math.Abs(point.X - x * scale) > 24 || Math.Abs(point.Y - y * scale) > 24) { return; }
            form.BeginInvoke((MethodInvoker)delegate
            {
                if (form.IsDisposed || !Seamless || GetAsyncKeyState(1) >= 0) { return; }
                Point p = Cursor.Position;
                ReleaseCapture();
                SendMessage(form.Handle, clicks == 2 ? 0x00A3 : 0x00A1, new IntPtr(2), // WM_NCLBUTTON(DBLCLK|DOWN), HTCAPTION
                    new IntPtr((p.X & 0xffff) | ((p.Y & 0xffff) << 16)));
            });
        }

        // Seamless frame messages. band says whether a client point outside the page is a caption band to drag.
        internal bool HandleMessage(ref Message message, Func<Point, bool> band)
        {
            if (!Seamless) { return false; }
            IntPtr result;
            bool handled = DwmDefWindowProc(message.HWnd, message.Msg, message.WParam, message.LParam, out result);
            if (message.Msg == 0x0083 && message.WParam != IntPtr.Zero) // WM_NCCALCSIZE
            {
                // Use the window's own rectangle, not DefWindowProc's caption-inset rectangle. DWM draws its buttons
                // in the extended frame. Keep the side and bottom sizing borders. The top stays at the window's top,
                // maximized too: with any non-client area above the client area, DwmDefWindowProc draws the caption
                // buttons but does not hit-test them, so they take no click. The page starts at OffscreenTop instead.
                Rect client = (Rect)Marshal.PtrToStructure(message.LParam, typeof(Rect));
                int horizontal = FrameThickness(32);
                int vertical = FrameThickness(33);
                client.Left += horizontal;
                client.Right -= horizontal;
                client.Bottom -= vertical;
                Marshal.StructureToPtr(client, message.LParam, false);
                message.Result = IntPtr.Zero;
                return true;
            }
            if (handled)
            {
                // DWM answers the caption buttons, including HTMAXBUTTON for the Windows 11 snap layouts.
                message.Result = result;
                return true;
            }
            if (message.Msg == 0x0084) // WM_NCHITTEST
            {
                Point p = form.PointToClient(new Point(unchecked((short)message.LParam.ToInt64()),
                    unchecked((short)(message.LParam.ToInt64() >> 16))));
                if (p.Y >= 0 && p.Y < TopResize && !IsZoomed(message.HWnd))
                {
                    int side = FrameThickness(32);
                    message.Result = new IntPtr(p.X < side ? 13 : p.X >= form.ClientSize.Width - side ? 14 : 12);
                    return true;
                }
                if (band(p))
                {
                    message.Result = new IntPtr(2); // HTCAPTION
                    return true;
                }
            }
            return false;
        }

        // Blur behind an empty region: DWM composes the window with its per-pixel alpha and adds no material.
        static bool SetClear(IntPtr hwnd, bool on)
        {
            IntPtr region = CreateRectRgn(0, 0, -1, -1);
            try
            {
                var blur = new BlurBehind { Flags = 3, Enable = on, Region = region }; // DWM_BB_ENABLE | DWM_BB_BLURREGION
                return DwmEnableBlurBehindWindow(hwnd, ref blur) == 0;
            }
            finally { DeleteObject(region); }
        }

        static bool SetAccent(IntPtr hwnd, int state, int flags)
        {
            var accent = new AccentPolicy { State = state, Flags = flags, GradientColor = 0 };
            int size = Marshal.SizeOf(typeof(AccentPolicy));
            IntPtr data = Marshal.AllocHGlobal(size);
            try
            {
                Marshal.StructureToPtr(accent, data, false);
                var attribute = new CompositionData { Attribute = 19, Data = data, Size = size }; // WCA_ACCENT_POLICY
                return SetWindowCompositionAttribute(hwnd, ref attribute);
            }
            catch (EntryPointNotFoundException) { return false; }
            finally { Marshal.FreeHGlobal(data); }
        }

        [StructLayout(LayoutKind.Sequential)] struct Margins { public int Left, Right, Top, Bottom; }
        [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)] struct PaintParams { public int Size, Flags; public IntPtr Exclude, Blend; }
        [StructLayout(LayoutKind.Sequential)] struct AccentPolicy { public int State, Flags, GradientColor, AnimationId; }
        [StructLayout(LayoutKind.Sequential)] struct CompositionData { public int Attribute; public IntPtr Data; public int Size; }
        [StructLayout(LayoutKind.Sequential)] struct BlurBehind
        {
            public int Flags;
            [MarshalAs(UnmanagedType.Bool)] public bool Enable;
            public IntPtr Region;
            [MarshalAs(UnmanagedType.Bool)] public bool TransitionOnMaximized;
        }
        [DllImport("gdi32.dll")] static extern IntPtr CreateRectRgn(int left, int top, int right, int bottom);
        [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr handle);
        [DllImport("gdi32.dll")] static extern IntPtr CreateSolidBrush(int color);
        [DllImport("user32.dll")] static extern int FillRect(IntPtr hdc, ref Rect rect, IntPtr brush);
        [DllImport("uxtheme.dll")] static extern IntPtr BeginBufferedPaint(IntPtr hdc, ref Rect target, int format, ref PaintParams options, out IntPtr dc);
        [DllImport("uxtheme.dll")] static extern int BufferedPaintSetAlpha(IntPtr buffer, ref Rect target, byte alpha);
        [DllImport("uxtheme.dll")] static extern int EndBufferedPaint(IntPtr buffer, bool update);
        [DllImport("dwmapi.dll")] static extern int DwmEnableBlurBehindWindow(IntPtr hwnd, ref BlurBehind blur);
        [DllImport("user32.dll")] static extern bool SetWindowCompositionAttribute(IntPtr hwnd, ref CompositionData data);
        internal static bool IsForeground(IntPtr hwnd) { return GetForegroundWindow() == hwnd; }
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll")] static extern bool ReleaseCapture();
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr hwnd, int msg, IntPtr wp, IntPtr lp);
        [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, int msg, IntPtr wp, IntPtr lp);
        [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hwnd, int index);
        [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr hwnd, int index, int value);
        [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint action, uint param, ref int value, uint ini);
        [DllImport("user32.dll")] static extern IntPtr GetSystemMenu(IntPtr hwnd, bool revert);
        [DllImport("user32.dll")] static extern bool EnableMenuItem(IntPtr menu, uint item, uint flags);
        [DllImport("user32.dll")] static extern int TrackPopupMenu(IntPtr menu, uint flags, int x, int y, int reserved, IntPtr hwnd, IntPtr rect);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, uint flags);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
        [DllImport("user32.dll")] internal static extern bool IsZoomed(IntPtr hwnd);
        [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
        [DllImport("user32.dll")] static extern int GetSystemMetricsForDpi(int index, uint dpi);
        [DllImport("dwmapi.dll")] static extern int DwmIsCompositionEnabled(out bool enabled);
        [DllImport("dwmapi.dll")] static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref Margins margins);
        [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int index, ref int value, int size);
        [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int index, out Rect rect, int size);
        [DllImport("dwmapi.dll")] static extern bool DwmDefWindowProc(IntPtr hwnd, int msg, IntPtr wp, IntPtr lp, out IntPtr result);
    }
}
