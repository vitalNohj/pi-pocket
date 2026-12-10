// This driver runs on the interactive Windows installer runner. It is not shipped with the app.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

static class WindowInput
{
    [StructLayout(LayoutKind.Sequential)]
    struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct GuiThread
    {
        public uint Size, Flags;
        public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
        public Rect CaretRect;
    }
    // The x64 input driver uses the KEYBDINPUT member of the INPUT union (40 bytes).
    [StructLayout(LayoutKind.Explicit, Size = 40)]
    struct ScanInput
    {
        [FieldOffset(0)] public uint Type;
        [FieldOffset(10)] public ushort Scan;
        [FieldOffset(12)] public uint Flags;
    }
    delegate bool Visitor(IntPtr window, IntPtr ignored);

    [DllImport("user32.dll")] static extern bool EnumWindows(Visitor visit, IntPtr ignored);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int max);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int max);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint threadId, ref GuiThread info);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Point point);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr first, IntPtr second);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
    [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] static extern uint MapVirtualKeyEx(uint code, uint map, IntPtr layout);
    [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr LoadKeyboardLayout(string name, uint flags);
    [DllImport("user32.dll")] static extern uint SendInput(uint count, ScanInput[] input, int size);

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            if (args[0] == "launch")
            {
                using (Process app = Process.Start(new ProcessStartInfo(args[1]) { UseShellExecute = true, WindowStyle = ProcessWindowStyle.Normal }))
                {
                    Console.WriteLine(app.Id);
                }
                return 0;
            }

            if (args[0] == "image-color")
            {
                using (var image = new Bitmap(args[1]))
                {
                    Color color = image.GetPixel(int.Parse(args[2], CultureInfo.InvariantCulture), int.Parse(args[3], CultureInfo.InvariantCulture));
                    Console.WriteLine("{0} {1} {2}", color.R, color.G, color.B);
                }
                return 0;
            }

            SetProcessDpiAwarenessContext(new IntPtr(-4)); // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
            if (args[0] == "screen-click")
            {
                if (!SetCursorPos(int.Parse(args[1], CultureInfo.InvariantCulture), int.Parse(args[2], CultureInfo.InvariantCulture)))
                {
                    throw new InvalidOperationException("Cannot move the pointer to the menu command.");
                }
                mouse_event(2, 0, 0, 0, UIntPtr.Zero);
                mouse_event(4, 0, 0, 0, UIntPtr.Zero);
                return 0;
            }
            if (args[0] == "escape" || args[0] == "dictation-tap")
            {
                SendKeys.SendWait(args[0] == "escape" ? "{ESC}" : "{F9}");
                return 0;
            }
            if (args[0] == "standard-user")
            {
                using (var identity = WindowsIdentity.GetCurrent())
                {
                    Console.Write(!new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator) ? "yes" : "no");
                }
                return 0;
            }
            if (args[0] == "dictation-editor")
            {
                var form = new Form { Text = "Offline dictation test editor", Width = 480, Height = 240, StartPosition = FormStartPosition.CenterScreen };
                var first = new TextBox { AccessibleName = "Original field", Top = 24, Left = 24, Width = 400, Text = "Original: " };
                var second = new TextBox { AccessibleName = "Other field", Top = 64, Left = 24, Width = 400, Text = "Unchanged" };
                var secret = new TextBox { AccessibleName = "Password field", Top = 104, Left = 24, Width = 400, UseSystemPasswordChar = true };
                form.Controls.AddRange(new Control[] { first, second, secret });
                form.Shown += delegate { first.Focus(); first.SelectionStart = first.TextLength; form.Activate(); };
                Application.Run(form);
                return 0;
            }
            if (args[0] == "clipboard-get")
            {
                Console.Write(Clipboard.GetText());
                return 0;
            }
            if (args[0] == "clipboard-set")
            {
                Clipboard.SetText(args[1]);
                return 0;
            }

            int pid = int.Parse(args[0], CultureInfo.InvariantCulture);
            string operation = args[1];
            if (operation == "window-state")
            {
                LogWindowState(pid);
                if (args.Length > 2) { Capture(SystemInformation.VirtualScreen, args[2]); }
                return 0;
            }
            if (operation == "tray-shot")
            {
                RunnerTray(pid, args[2], args[3]);
                return 0;
            }
            if (operation == "tray" || operation == "dictation-tray")
            {
                Tray(pid, args[2], args[3], args[4], args[5], args[6], operation == "dictation-tray");
                return 0;
            }
            if (operation == "wait-closed")
            {
                WaitForWindow(pid, args[2], closed: true);
                return 0;
            }
            if (operation == "count")
            {
                int count = 0;
                EnumWindows(delegate(IntPtr w, IntPtr ignored)
                {
                    if (MatchesWindow(w, pid, args[2])) { count++; }
                    return true;
                }, IntPtr.Zero);
                Console.WriteLine(count);
                return 0;
            }
            if (operation == "front-text")
            {
                WaitForNamed(delegate
                {
                    IntPtr front = GetForegroundWindow();
                    return MatchesWindow(front, pid, args[2]) ? Named(AutomationElement.FromHandle(front), args[3]) : null;
                }, args[3]);
                return 0;
            }
            IntPtr window = WaitForWindow(pid, args[2]);
            if (operation == "find") { return 0; }
            if (operation == "peek-text" || operation == "peek-words")
            {
                WaitForNamed(() => MatchingText(AutomationElement.FromHandle(window), args[3], operation == "peek-words"), args[3]);
                return 0;
            }
            if (operation == "foreground")
            {
                if (GetForegroundWindow() != window) { throw new InvalidOperationException("The dictation pill took focus from the test editor."); }
                return 0;
            }
            if (operation == "shot-without-focus") { Screenshot(window, args[3]); return 0; }
            if (operation == "minimize")
            {
                ShowWindow(window, 6); // SW_MINIMIZE
                for (int i = 0; i < 25 && !IsIconic(window); i++) { Thread.Sleep(200); }
                if (!IsIconic(window)) { throw new InvalidOperationException("The installed window did not minimize."); }
                return 0;
            }
            if (operation == "expect-front")
            {
                // Back must end on a shown, restored window that has the focus, without help from the driver.
                for (int i = 0; i < 50 && (IsIconic(window) || !IsWindowVisible(window) || GetForegroundWindow() != window); i++)
                {
                    Thread.Sleep(200);
                }
                if (!IsWindowVisible(window) || IsIconic(window) || GetForegroundWindow() != window)
                {
                    throw new InvalidOperationException("'" + args[2] + "' is not a visible, restored foreground window: " +
                        DescribeWindow(GetForegroundWindow()) + " has the focus.");
                }
                return 0;
            }
            if (operation == "close" || operation == "close-to-tray")
            {
                if (!PostMessage(window, 0x0112, new IntPtr(0xF060), IntPtr.Zero))
                {
                    throw new InvalidOperationException("Cannot close the installed window.");
                }
                if (operation == "close-to-tray")
                {
                    for (int i = 0; i < 25 && IsWindowVisible(window); i++) { Thread.Sleep(200); }
                    if (IsWindowVisible(window)) { throw new InvalidOperationException("The installed window did not hide to the tray."); }
                }
                return 0;
            }

            SetForegroundWindow(window);
            if (operation == "press-ready")
            {
                PressReady(window, args[3]);
                Thread.Sleep(250);
                return 0;
            }
            Thread.Sleep(180);
            if (GetForegroundWindow() != window) { throw new InvalidOperationException("The installed window is not in the foreground."); }

            switch (operation)
            {
                case "expect-field": WaitForField(window, args[3], args.Length > 4 ? args[4] : null); break;
                case "expect-text": WaitForNamed(() => Named(AutomationElement.FromHandle(window), args[3]), args[3]); break;
                case "expect-prefix": WaitForNamed(() => MatchingText(AutomationElement.FromHandle(window), args[3]), args[3]); break;
                case "focus-field": FocusField(window, args[3]); break;
                case "read-field": Console.Write(FieldValue(WaitForNamed(() => NamedEdit(window, args[3]), args[3]))); break;
                case "set-field": SetField(window, args[3], args[4]); break;
                case "press": ClickElement(WaitForNamed(() => Named(AutomationElement.FromHandle(window), args[3]), args[3])); break;
                case "press-local": PressNamed(window, args[3]); break;
                case "toggle-check": ClickElement(WaitForNamed(() => Named(AutomationElement.FromHandle(window), args[3], ControlType.CheckBox), args[3])); break;
                case "focus-choice": ClickElement(WaitForNamed(() => Named(AutomationElement.FromHandle(window), args[3], ControlType.ComboBox), args[3])); break;
                case "modified":
                    var link = WaitForNamed(() => Named(AutomationElement.FromHandle(window), args[3]), args[3]);
                    byte modifier = args[4] == "shift" ? (byte)0x10 : (byte)0x11;
                    keybd_event(modifier, 0, 0, UIntPtr.Zero);
                    try { ClickElement(link); }
                    finally { keybd_event(modifier, 0, 2, UIntPtr.Zero); }
                    break;
                case "mouse-back":
                case "mouse-forward":
                    PointAt(WaitForNamed(() => Named(AutomationElement.FromHandle(window), args[3]), args[3]));
                    uint button = operation == "mouse-back" ? 1u : 2u;
                    mouse_event(0x80, 0, 0, button, UIntPtr.Zero); // XBUTTONDOWN
                    mouse_event(0x100, 0, 0, button, UIntPtr.Zero); // XBUTTONUP
                    break;
                case "shot": Screenshot(window, args[3]); break;
                case "context": PageContext(window, args[3], args[4], args.Length > 5 ? args[5] : null); break;
                case "choose-tray-style":
                    ClickElement(WaitForNamed(() => Named(AutomationElement.FromHandle(window), "Tray menu style"), "Tray menu style"));
                    SendKeys.SendWait("{HOME}{ENTER}"); // Windows (the first option).
                    break;
                case "menu":
                    // WinForms ToolStrip items expose bounds, but not always a UIA clickable point.
                    var group = WaitForNamed(() => Named(AutomationElement.FromHandle(window), args[3], ControlType.MenuItem) ??
                        Named(AutomationElement.FromHandle(window), "&" + args[3], ControlType.MenuItem), args[3]);
                    if (group.Current.BoundingRectangle.IsEmpty) { throw new InvalidOperationException("The menu has no screen bounds."); }
                    PointAt(group, 2);
                    PointAt(WaitForUI(pid, args[4], true), 2);
                    break;
                case "dictation-menu": DictationMenu(pid, window, args[3], args.Length > 4 ? args[4] : null); break;
                case "dictation-keys": DictationKeys(window, args); break;
                case "dictation-layout": DictationLayout(window, args[3]); break;
                case "click": Click(window, int.Parse(args[3], CultureInfo.InvariantCulture), int.Parse(args[4], CultureInfo.InvariantCulture)); break;
                case "type": SendKeys.SendWait(args[3]); break;
                case "paste":
                    FocusField(window, args[4]);
                    Clipboard.SetText(args[3]);
                    SendKeys.SendWait("^a^v");
                    break;
                case "type-private":
                    string code = Console.ReadLine();
                    if (code == null || !System.Text.RegularExpressions.Regex.IsMatch(code, "^[A-Z0-9]{4}(-[A-Z0-9]{4}){2}$"))
                    {
                        throw new ArgumentException("Expected a disposable code on stdin.");
                    }
                    SendKeys.SendWait(code);
                    break;
                case "new": SendKeys.SendWait("^n"); break;
                case "reload": SendKeys.SendWait("^r"); break;
                case "settings": SendKeys.SendWait("^,"); break;
                case "escape-window": SendKeys.SendWait("{ESC}"); break;
                case "new-window": SendKeys.SendWait("^+n"); break;
                case "back": SendKeys.SendWait("%{LEFT}"); break;
                case "forward": SendKeys.SendWait("%{RIGHT}"); break;
                case "zoom-out": SendKeys.SendWait("^-"); break;
                case "full-screen": SendKeys.SendWait("{F11}"); break;
                case "tab": SendKeys.SendWait("{TAB}"); break;
                case "chooseNext": SendKeys.SendWait("{DOWN}{ENTER}"); break;
                case "page-down": SendKeys.SendWait("{PGDN}"); break;
                case "selectAll": SendKeys.SendWait("^a"); break;
                case "select-file":
                    Clipboard.SetText(args[3]);
                    SendKeys.SendWait("%n^v{ENTER}");
                    break;
                default: throw new ArgumentException("Unknown test operation.");
            }
            Thread.Sleep(250);
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }

    static IntPtr FocusWindow(IntPtr window)
    {
        int pid;
        uint thread = GetWindowThreadProcessId(window, out pid);
        var gui = new GuiThread { Size = (uint)Marshal.SizeOf(typeof(GuiThread)) };
        return GetGUIThreadInfo(thread, ref gui) && gui.Focus != IntPtr.Zero ? gui.Focus : window;
    }

    static IntPtr Layout(IntPtr window)
    {
        int pid;
        return GetKeyboardLayout(GetWindowThreadProcessId(window, out pid));
    }

    static void DictationLayout(IntPtr window, string name)
    {
        // Avoid taking focus from a target that already has the standard US layout.
        // The full HKL distinguishes it from US-International, which also has language 0409.
        var us = new IntPtr(0x04090409);
        if (name == "00000409" && Layout(window) == us && Layout(FocusWindow(window)) == us)
        {
            Console.WriteLine("Active keyboard layout: {0} (HKL {1:X8})", name, us.ToInt64());
            return;
        }

        // Run only on the disposable installer runner. Windows 8+ only loads a layout
        // for the process with focus. Do not change the signed-in user's language list.
        IntPtr layout;
        using (var picker = new Form { Width = 220, Height = 100, Text = "Keyboard layout test", TopMost = true })
        {
            picker.Show();
            SetForegroundWindow(picker.Handle);
            Application.DoEvents();
            if (GetForegroundWindow() != picker.Handle)
            {
                // Windows can deny SetForegroundWindow when the target got the last input.
                Click(picker.Handle, 30, 20);
                Application.DoEvents();
            }
            if (GetForegroundWindow() != picker.Handle) { throw new InvalidOperationException("Cannot focus the layout test window."); }
            layout = LoadKeyboardLayout(name, 1);
            SetForegroundWindow(window);
        }
        int language = int.Parse(name.Substring(4), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
        if ((layout.ToInt64() & 0xFFFF) != language || (name == "00000409" && layout != us))
        {
            throw new InvalidOperationException("Cannot load test keyboard layout " + name + ".");
        }
        SetForegroundWindow(window);
        IntPtr focus = FocusWindow(window);
        foreach (IntPtr target in focus == window ? new[] { window } : new[] { window, focus })
        {
            if (!PostMessage(target, 0x0050, IntPtr.Zero, layout)) { throw new InvalidOperationException("Cannot request a test layout change."); }
        }
        for (int i = 0; i < 20; i++)
        {
            if (GetForegroundWindow() == window && Layout(FocusWindow(window)) == layout && Layout(window) == layout)
            {
                Console.WriteLine("Active keyboard layout: {0} (HKL {1:X8})", name, layout.ToInt64());
                return;
            }
            Thread.Sleep(100);
        }
        throw new InvalidOperationException("The test window did not switch to keyboard layout " + name + ".");
    }

    static void DictationKeys(IntPtr window, string[] args)
    {
        int duration = int.Parse(args[3], CultureInfo.InvariantCulture);
        IntPtr layout = Layout(FocusWindow(window));
        uint[] scans = Array.ConvertAll(args[4].Split(','), item => item.StartsWith("scan:", StringComparison.Ordinal)
            ? byte.Parse(item.Substring(5), CultureInfo.InvariantCulture)
            : MapVirtualKeyEx(byte.Parse(item, CultureInfo.InvariantCulture), 4, layout));
        if (duration < 0 || duration > 2000 || scans.Length > 5 || Array.IndexOf(scans, 0u) >= 0)
        {
            throw new ArgumentException("Invalid dictation input.");
        }
        int pressed = 0;
        try
        {
            for (; pressed < scans.Length; pressed++) { PostDictationScan(scans[pressed], false); }
            if (args.Length > 5 && args[5] == "repeat")
            {
                Thread.Sleep(duration / 2);
                PostDictationScan(scans[scans.Length - 1], false);
                duration -= duration / 2;
            }
            Thread.Sleep(duration);
        }
        finally
        {
            for (int i = pressed - 1; i >= 0; i--) { PostDictationScan(scans[i], true); }
        }
    }

    static void PostDictationScan(uint scan, bool released)
    {
        var input = new ScanInput { Type = 1, Scan = (byte)scan,
            Flags = 8u | (scan > 255 ? 1u : 0u) | (released ? 2u : 0u) };
        if (SendInput(1, new[] { input }, Marshal.SizeOf(typeof(ScanInput))) != 1)
        {
            throw new InvalidOperationException("Windows did not send the test keystroke.");
        }
        Thread.Sleep(30);
    }

    static AutomationElement Named(AutomationElement root, string name, ControlType type = null)
    {
        Condition match = new PropertyCondition(AutomationElement.NameProperty, name);
        if (type != null) { match = new AndCondition(match, new PropertyCondition(AutomationElement.ControlTypeProperty, type)); }
        return root.FindFirst(TreeScope.Descendants, match);
    }

    static AutomationElement NamedEdit(IntPtr window, string name)
    {
        return Named(AutomationElement.FromHandle(window), name, ControlType.Edit);
    }

    static AutomationElement FocusField(IntPtr window, string name)
    {
        var field = WaitForNamed(() => NamedEdit(window, name), name);
        field.SetFocus();
        Thread.Sleep(150);
        return field;
    }

    static void SetField(IntPtr window, string name, string value)
    {
        var field = FocusField(window, name);
        object pattern;
        if (!field.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
        {
            throw new InvalidOperationException("Cannot edit the field '" + name + "'.");
        }
        ((ValuePattern)pattern).SetValue(value);
    }

    static AutomationElement MatchingText(AutomationElement root, string text, bool anywhere = false)
    {
        // Prefer text on screen; return text scrolled out of view so WaitForNamed can scroll to it.
        AutomationElement hidden = null;
        foreach (AutomationElement item in root.FindAll(TreeScope.Descendants, Condition.TrueCondition))
        {
            string name = item.Current.Name;
            if (!(anywhere ? name.IndexOf(text, StringComparison.OrdinalIgnoreCase) >= 0 : name.StartsWith(text, StringComparison.Ordinal))) { continue; }
            if (!item.Current.IsOffscreen) { return item; }
            if (hidden == null) { hidden = item; }
        }
        return hidden;
    }

    static AutomationElement WaitForNamed(Func<AutomationElement> find, string name, bool allowOffscreen = false)
    {
        Stopwatch wait = Stopwatch.StartNew();
        while (wait.Elapsed.TotalSeconds < 15)
        {
            try
            {
                AutomationElement item = find();
                if (item != null && !allowOffscreen && item.Current.IsOffscreen && ScrollIntoView(item)) { item = find(); }
                if (item != null && (allowOffscreen || !item.Current.IsOffscreen)) { return item; }
            }
            catch (ElementNotAvailableException) { }
            Thread.Sleep(200);
        }
        throw new InvalidOperationException("Could not see '" + name + "' in the installed app or notification area.");
    }

    // A Settings control below the fold is offscreen to UI Automation until the page scrolls to it.
    static bool ScrollIntoView(AutomationElement item)
    {
        object pattern;
        if (!item.TryGetCurrentPattern(ScrollItemPattern.Pattern, out pattern)) { return false; }
        try { ((ScrollItemPattern)pattern).ScrollIntoView(); }
        catch (InvalidOperationException) { return false; }
        Thread.Sleep(300);
        return true;
    }

    static void PressNamed(IntPtr window, string name)
    {
        AutomationElement item = WaitForNamed(() =>
        {
            AutomationElement found = Named(AutomationElement.FromHandle(window), name);
            return found != null && found.Current.IsEnabled ? found : null;
        }, name, allowOffscreen: true);
        object pattern;
        if (item.Current.IsOffscreen && item.TryGetCurrentPattern(InvokePattern.Pattern, out pattern))
        {
            // The Settings form can extend below the initial viewport on hosted desktops.
            ((InvokePattern)pattern).Invoke();
        }
        else { ClickElement(item); }
    }

    static void ClickElement(AutomationElement item)
    {
        System.Windows.Point point;
        bool clickable = item.TryGetClickablePoint(out point);
        // A control scrolled above the window can still read as on screen, with no clickable point: scroll it back.
        // A section's page also slides in for 400 ms; its controls can have no clickable point until it settles.
        if (!clickable && ScrollIntoView(item)) { clickable = item.TryGetClickablePoint(out point); }
        for (int i = 0; !clickable && i < 10; i++)
        {
            Thread.Sleep(200);
            clickable = item.TryGetClickablePoint(out point);
        }
        if (!clickable)
        {
            // WebView2 can publish no clickable point for a control a frame paints over without covering it, such
            // as a switch in the see-through Settings page. Click the middle of its visible bounds, as a person does.
            System.Windows.Rect bounds = item.Current.BoundingRectangle;
            if (bounds.IsEmpty || bounds.Width < 1 || bounds.Height < 1)
            {
                throw new InvalidOperationException("The control cannot be clicked: it has no screen bounds.");
            }
            point = new System.Windows.Point(bounds.X + bounds.Width / 2, bounds.Y + bounds.Height / 2);
            IntPtr owner = WindowAt(new Point { X = (int)point.X, Y = (int)point.Y });
            Console.Error.WriteLine("No clickable point; clicking the middle of " + bounds + " over " + DescribeWindow(owner) + ".");
        }
        // A seamless window's caption buttons and top resize edge sit over the top band of the page. A control that
        // scrolled into that band gets a click on the frame, so scroll the page down a step first, as a person would.
        Rect frame;
        IntPtr root = WindowAt(new Point { X = (int)point.X, Y = (int)point.Y });
        for (int i = 0; i < 4 && root != IntPtr.Zero && GetWindowRect(root, out frame) && point.Y - frame.Top < 56; i++)
        {
            SetCursorPos((frame.Left + frame.Right) / 2, (frame.Top + frame.Bottom) / 2);
            mouse_event(0x0800, 0, 0, 120, UIntPtr.Zero); // MOUSEEVENTF_WHEEL, one notch up
            Thread.Sleep(300);
            if (!item.TryGetClickablePoint(out point)) { break; }
        }
        // The page can still move: a bar above it can appear after load. Click where the control has stopped.
        for (int i = 0; i < 10; i++)
        {
            Thread.Sleep(150);
            System.Windows.Point next;
            if (!item.TryGetClickablePoint(out next) || next == point) { break; }
            point = next;
        }
        if (!SetCursorPos((int)point.X, (int)point.Y)) { throw new InvalidOperationException("Cannot move the pointer to the control."); }
        Point at = new Point { X = (int)point.X, Y = (int)point.Y };
        Console.Error.WriteLine("Click '" + LogValue(item.Current.Name) + "' at " + at.X + "," + at.Y + " over " + DescribeWindow(WindowAt(at)) + ".");
        mouse_event(2, 0, 0, 0, UIntPtr.Zero);
        mouse_event(4, 0, 0, 0, UIntPtr.Zero);
    }

    static IntPtr WindowAt(Point point)
    {
        return GetAncestor(WindowFromPoint(point), 2); // GA_ROOT, not the owner of a dialog.
    }

    static string DescribeWindow(IntPtr window)
    {
        if (window == IntPtr.Zero) { return "none"; }
        int pid;
        Rect rect;
        var title = new StringBuilder(256);
        var kind = new StringBuilder(128);
        GetWindowThreadProcessId(window, out pid);
        GetWindowText(window, title, title.Capacity);
        GetClassName(window, kind, kind.Capacity);
        GetWindowRect(window, out rect);
        return string.Format("0x{0:x} pid={1} class={2} title='{3}' bounds={4},{5},{6},{7}",
            window.ToInt64(), pid, kind, LogValue(title.ToString()), rect.Left, rect.Top, rect.Right, rect.Bottom);
    }

    static void LogWindowState(int pid)
    {
        Console.WriteLine("Foreground: " + DescribeWindow(GetForegroundWindow()));
        var gui = new GuiThread { Size = (uint)Marshal.SizeOf(typeof(GuiThread)) };
        if (GetGUIThreadInfo(0, ref gui))
        {
            Console.WriteLine("GUI flags: 0x{0:x}; keyboard focus: {1}; menu owner: {2}",
                gui.Flags, DescribeWindow(gui.Focus), DescribeWindow(gui.MenuOwner));
        }
        Point point;
        if (GetCursorPos(out point))
        {
            Console.WriteLine("Pointer at {0},{1}: {2}", point.X, point.Y, DescribeWindow(WindowAt(point)));
        }
        var windows = VisibleWindows(pid);
        Console.WriteLine("Open windows of app PID {0}: {1}", pid, windows.Count);
        foreach (IntPtr window in windows) { Console.WriteLine("  " + DescribeWindow(window)); }
    }

    static void PressReady(IntPtr window, string name)
    {
        Point at = new Point();
        string blocked = null;
        WaitForNamed(() =>
        {
            var item = Named(AutomationElement.FromHandle(window), name);
            System.Windows.Point point;
            if (item == null || item.Current.IsOffscreen || !item.Current.IsEnabled || !item.TryGetClickablePoint(out point)) { return null; }
            at.X = (int)point.X;
            at.Y = (int)point.Y;
            if (GetForegroundWindow() != window || WindowAt(at) != window)
            {
                blocked = "foreground " + DescribeWindow(GetForegroundWindow()) + "; click point " + DescribeWindow(WindowAt(at));
                return null;
            }
            return item;
        }, name);
        if (blocked != null) { Console.WriteLine("Waited before '{0}': {1}", name, blocked); }
        // A bar can open above the page after it loads and move the control: click where it has stopped.
        AutomationElement target = Named(AutomationElement.FromHandle(window), name);
        for (int i = 0; target != null && i < 10; i++)
        {
            Thread.Sleep(150);
            System.Windows.Point next;
            if (!target.TryGetClickablePoint(out next) || ((int)next.X == at.X && (int)next.Y == at.Y)) { break; }
            Console.WriteLine("'{0}' moved from {1},{2} to {3},{4}.", name, at.X, at.Y, (int)next.X, (int)next.Y);
            at.X = (int)next.X;
            at.Y = (int)next.Y;
        }
        if (!SetCursorPos(at.X, at.Y) || GetForegroundWindow() != window || WindowAt(at) != window)
        {
            throw new InvalidOperationException("The target changed before clicking '" + name + "'. No click sent.");
        }
        mouse_event(2, 0, 0, 0, UIntPtr.Zero);
        mouse_event(4, 0, 0, 0, UIntPtr.Zero);
    }

    static void VisitUIWindows(int pid, Func<AutomationElement, string, bool> visit)
    {
        EnumWindows(delegate(IntPtr window, IntPtr ignored)
        {
            if (!IsWindowVisible(window)) { return true; }
            string windowClass = "";
            if (pid != 0)
            {
                int owner;
                GetWindowThreadProcessId(window, out owner);
                if (owner != pid) { return true; }
            }
            else
            {
                var name = new StringBuilder(128);
                GetClassName(window, name, name.Capacity);
                windowClass = name.ToString();
                switch (windowClass)
                {
                    case "Shell_TrayWnd":
                    case "Shell_SecondaryTrayWnd":
                    case "TopLevelWindowForOverflowXamlIsland":
                    case "NotifyIconOverflowWindow":
                        break;
                    default: return true;
                }
            }
            try
            {
                AutomationElement root = AutomationElement.FromHandle(window);
                return root == null || visit(root, windowClass);
            }
            catch (ElementNotAvailableException) { return true; }
            catch (COMException) { return true; }
        }, IntPtr.Zero);
    }

    static AutomationElement FindUI(int pid, string text, bool exact, bool notificationIcon = false)
    {
        AutomationElement result = null;
        VisitUIWindows(pid, (root, _) =>
        {
            foreach (AutomationElement element in root.FindAll(TreeScope.Subtree,
                new PropertyCondition(AutomationElement.IsOffscreenProperty, false)))
            {
                var info = element.Current;
                string name = info.Name ?? "";
                bool matches = notificationIcon ? info.ControlType == ControlType.Button &&
                    IconNameMatches(name, text) && InNotificationArea(element, root) :
                    exact ? name == text : name.IndexOf(text, StringComparison.OrdinalIgnoreCase) >= 0;
                if (matches && !info.BoundingRectangle.IsEmpty)
                {
                    result = element;
                    return false;
                }
            }
            return true;
        });
        return result;
    }

    static bool IconNameMatches(string name, string label)
    {
        if (name.IndexOf("Desktop Settings", StringComparison.OrdinalIgnoreCase) >= 0 ||
            !name.StartsWith(label, StringComparison.OrdinalIgnoreCase)) { return false; }
        return name.Length == label.Length || " (\r\n".IndexOf(name[label.Length]) >= 0;
    }

    static bool InNotificationArea(AutomationElement element, AutomationElement root)
    {
        // Win11 can expose both the taskbar app list and notification buttons in one XAML root.
        // The legacy taskbar puts running apps below the MSTaskList toolbar instead.
        for (AutomationElement item = element; item != null && !item.Equals(root); item = TreeWalker.RawViewWalker.GetParent(item))
        {
            var info = item.Current;
            string name = info.Name ?? "";
            string className = info.ClassName ?? "";
            string id = info.AutomationId ?? "";
            if (name.IndexOf("Desktop Settings", StringComparison.OrdinalIgnoreCase) >= 0 ||
                name.Equals("Running applications", StringComparison.OrdinalIgnoreCase) ||
                className.StartsWith("Taskbar.TaskList", StringComparison.OrdinalIgnoreCase) ||
                className.StartsWith("MSTask", StringComparison.OrdinalIgnoreCase) ||
                id.StartsWith("TaskList", StringComparison.OrdinalIgnoreCase)) { return false; }
        }
        return true;
    }

    static string LogValue(string text)
    {
        return (text ?? "").Replace("\\", "\\\\").Replace("\r", "\\r").Replace("\n", "\\n");
    }

    static void LogTrayElements()
    {
        VisitUIWindows(0, (root, windowClass) =>
        {
            Console.Error.WriteLine("Tray UI Automation window: {0}", windowClass);
            foreach (AutomationElement item in root.FindAll(TreeScope.Subtree, Condition.TrueCondition))
            {
                try
                {
                    var info = item.Current;
                    Console.Error.WriteLine("  Name='{0}', ControlType={1}, ClassName='{2}', AutomationId='{3}', Offscreen={4}",
                        LogValue(info.Name), info.ControlType.ProgrammaticName, LogValue(info.ClassName), LogValue(info.AutomationId), info.IsOffscreen);
                }
                catch (ElementNotAvailableException) { Console.Error.WriteLine("  A tray element disappeared during enumeration."); }
                catch (COMException) { Console.Error.WriteLine("  Could not read a tray element."); }
            }
            return true;
        });
    }

    static AutomationElement WaitForUI(int pid, string text, bool exact = false, bool notificationIcon = false)
    {
        for (int i = 0; i < 20; i++)
        {
            AutomationElement element = FindUI(pid, text, exact, notificationIcon);
            if (element != null) { return element; }
            Thread.Sleep(200);
        }
        throw new InvalidOperationException("The tray did not show '" + text + "'.");
    }

    static void PointAt(AutomationElement element, uint down = 0, bool submenuArrow = false)
    {
        var rect = element.Current.BoundingRectangle;
        var x = submenuArrow ? rect.Right - Math.Min(12, rect.Width / 2) : rect.Left + rect.Width / 2;
        if (!SetCursorPos((int)x, (int)(rect.Top + rect.Height / 2)))
        {
            throw new InvalidOperationException("Cannot move the pointer to the tray item.");
        }
        if (down != 0)
        {
            mouse_event(down, 0, 0, 0, UIntPtr.Zero);
            mouse_event(down * 2, 0, 0, 0, UIntPtr.Zero);
        }
    }

    static void PageContext(IntPtr window, string target, string path, string paste)
    {
        if (paste != null) { Clipboard.SetText(paste); }
        var root = AutomationElement.FromHandle(window);
        PointAt(WaitForNamed(() => Named(root, target), target), 8);
        var point = Cursor.Position;
        var screen = Screen.FromPoint(point).Bounds;
        Thread.Sleep(400);
        Capture(screen, path);
        Console.WriteLine("{0} {1} {2} {3}", screen.X, screen.Y, point.X - screen.X, point.Y - screen.Y);
    }

    static void RunnerTray(int pid, string label, string path)
    {
        // Open the installed app's real notification icon, including when Explorer hides it in overflow.
        var icon = FindUI(0, "Pi Pocket", false);
        if (icon == null)
        {
            PointAt(WaitForUI(0, "Show hidden icons"), 2);
            icon = WaitForUI(0, "Pi Pocket");
        }
        PointAt(icon, 8);
        // With a page open, the first row can read "Open Pi Pocket (N need you)".
        WaitForUI(pid, "Open Pi Pocket");
        var row = WaitForUI(pid, label, exact: true);
        Capture(SystemInformation.VirtualScreen, path);
        PointAt(row, 2);
        Thread.Sleep(250);
    }

    static string FieldValue(AutomationElement field)
    {
        object pattern;
        if (field == null) { return null; }
        if (field.Current.IsPassword) { return "<protected>"; }
        return field.TryGetCurrentPattern(ValuePattern.Pattern, out pattern) ?
            ((ValuePattern)pattern).Current.Value : null;
    }

    static string DescribeField(AutomationElement field, string value)
    {
        return field == null ? "no element" : field.Current.ControlType.ProgrammaticName + " '" +
            field.Current.Name + "', " + (value == null ? "no readable value" : "value length " + value.Length);
    }

    static void WaitForField(IntPtr window, string expected, string label)
    {
        // Poll observations only. The main WebView can report its hosting pane as global UIA focus.
        Stopwatch wait = Stopwatch.StartNew();
        string lastFocus = "No focus observation.";
        while (wait.Elapsed.TotalSeconds < 5)
        {
            try
            {
                IntPtr foreground = GetForegroundWindow();
                AutomationElement focus = AutomationElement.FocusedElement;
                AutomationElement field = label == null ? focus : NamedEdit(window, label);
                string value = FieldValue(field);
                if (foreground == window && field != null && field.Current.ControlType == ControlType.Edit &&
                    !field.Current.IsOffscreen && value == expected) { return; }

                var title = new StringBuilder(256);
                GetWindowText(foreground, title, title.Capacity);
                lastFocus = "Foreground window '" + title + "' (" + foreground + "). Focused: " +
                    DescribeField(focus, label == null ? value : FieldValue(focus)) + ".";
                if (label != null) { lastFocus += " Edit '" + label + "': " + DescribeField(field, value) + "."; }
            }
            catch (ElementNotAvailableException) { } // The WebView can replace an accessibility node while rendering.
            Thread.Sleep(100);
        }
        throw new InvalidOperationException("The field did not contain the fixture text. " + lastFocus);
    }

    static bool MatchesWindow(IntPtr window, int pid, string title)
    {
        int owner;
        GetWindowThreadProcessId(window, out owner);
        if (owner != pid || !IsWindowVisible(window)) { return false; }
        var caption = new StringBuilder(256);
        GetWindowText(window, caption, caption.Capacity);
        return caption.ToString() == title;
    }

    static IntPtr WaitForWindow(int pid, string title, bool closed = false)
    {
        using (Process app = Process.GetProcessById(pid))
        {
            Stopwatch wait = Stopwatch.StartNew();
            while (wait.Elapsed.TotalSeconds < 20 && !app.HasExited)
            {
                IntPtr result = IntPtr.Zero;
                EnumWindows(delegate(IntPtr window, IntPtr ignored)
                {
                    if (!MatchesWindow(window, pid, title)) { return true; }
                    result = window;
                    return false;
                }, IntPtr.Zero);
                if (closed ? result == IntPtr.Zero : result != IntPtr.Zero) { return result; }
                Thread.Sleep(250);
            }
            app.Refresh();
            string main = app.HasExited ? "app exited" : "main window: '" + app.MainWindowTitle + "'";
            throw new InvalidOperationException("The installed app did not " + (closed ? "close" : "show") +
                " '" + title + "' (" + main + ").");
        }
    }

    static void Click(IntPtr window, int x, int y)
    {
        double scale = GetDpiForWindow(window) / 96.0;
        var point = new Point { X = (int)Math.Round(x * scale), Y = (int)Math.Round(y * scale) };
        if (!ClientToScreen(window, ref point) || !SetCursorPos(point.X, point.Y))
        {
            throw new InvalidOperationException("Cannot move the pointer to the installed window.");
        }
        mouse_event(2, 0, 0, 0, UIntPtr.Zero);
        mouse_event(4, 0, 0, 0, UIntPtr.Zero);
    }

    static HashSet<IntPtr> VisibleWindows(int pid)
    {
        var visible = new HashSet<IntPtr>();
        EnumWindows(delegate(IntPtr window, IntPtr ignored)
        {
            int owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner == pid && IsWindowVisible(window)) { visible.Add(window); }
            return true;
        }, IntPtr.Zero);
        return visible;
    }

    static void DictationMenu(int pid, IntPtr window, string path, string select)
    {
        var before = VisibleWindows(pid);
        const int fixtureMenu = 0x8031; // Ask the isolated installed app to show its actual tray menu.
        if (!PostMessage(window, fixtureMenu, IntPtr.Zero, IntPtr.Zero))
        {
            throw new InvalidOperationException("Cannot ask the installed app to show the tray menu.");
        }

        Stopwatch wait = Stopwatch.StartNew();
        while (wait.Elapsed.TotalSeconds < 8)
        {
            var shown = VisibleWindows(pid);
            shown.ExceptWith(before);
            if (shown.Count != 0)
            {
                // Let the menu paint and verify that the popup stayed open for the screenshot.
                Thread.Sleep(250);
                shown.IntersectWith(VisibleWindows(pid));
                if (shown.Count != 0)
                {
                    Capture(SystemInformation.VirtualScreen, path);
                    if (select == null) { SendKeys.SendWait("{ESC}"); }
                    else { PointAt(WaitForUI(pid, select, exact: true), 2); }

                    wait.Restart();
                    while (wait.Elapsed.TotalSeconds < 5)
                    {
                        if (VisibleWindows(pid).IsSubsetOf(before)) { return; }
                        Thread.Sleep(100);
                    }
                    throw new InvalidOperationException("The installed app did not close the dictation tray menu.");
                }
            }
            Thread.Sleep(100);
        }
        throw new InvalidOperationException("The installed app did not show the dictation tray menu.");
    }

    static void Tray(int pid, string badge, string submenu, string select, string proof, string other, bool notificationIcon)
    {
        // Use Explorer's real icon (which may be under the overflow chevron), not app IPC.
        string label = badge == "-" ? "Pi Pocket" : "Pi Pocket (" + badge + ")";
        try
        {
            AutomationElement icon = FindUI(0, label, false, notificationIcon);
            if (icon == null)
            {
                PointAt(WaitForUI(0, "Show hidden icons"), 2);
                icon = WaitForUI(0, label, notificationIcon: notificationIcon);
            }
            if (notificationIcon)
            {
                var info = icon.Current;
                Console.Error.WriteLine("Notification icon for '{0}': Name='{1}', ControlType={2}",
                    select, LogValue(info.Name), info.ControlType.ProgrammaticName);
            }
            PointAt(icon, 8);
            WaitForUI(pid, "Open " + label, exact: notificationIcon);
            if (submenu != "-")
            {
                // When Explorer puts the icon directly on the taskbar, its tooltip can cover
                // the middle of the submenu row. Hover over the arrow, outside that tooltip.
                PointAt(WaitForUI(pid, submenu, exact: true), submenuArrow: true);
            }
            if (other != "-") { WaitForUI(pid, other); }
            // The completion pill also mentions Copy Last Dictation. Select the exact menu row.
            AutomationElement item = WaitForUI(pid, select, exact: notificationIcon);
            if (proof != "-") { Capture(SystemInformation.VirtualScreen, proof); }
            PointAt(item, 2);
            Thread.Sleep(250);
        }
        catch
        {
            if (notificationIcon) { LogTrayElements(); }
            if (proof != "-") { Capture(SystemInformation.VirtualScreen, proof); }
            throw;
        }
    }

    static void Screenshot(IntPtr window, string path)
    {
        Rect rect;
        if (!GetWindowRect(window, out rect)) { throw new InvalidOperationException("Cannot measure the installed window."); }
        Rectangle bounds = Rectangle.Intersect(Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom), SystemInformation.VirtualScreen);
        Capture(bounds, path);
    }

    static void Capture(Rectangle bounds, string path)
    {
        using (var image = new Bitmap(bounds.Width, bounds.Height))
        using (Graphics graphics = Graphics.FromImage(image))
        {
            graphics.CopyFromScreen(bounds.Location, System.Drawing.Point.Empty, bounds.Size);
            image.Save(path, ImageFormat.Png);
        }
    }
}
