using System;
using System.Runtime.InteropServices;
using System.Text;

namespace PiPocket
{
    // Insert into a specific native edit control, not the global input queue. Web views,
    // custom editors and anything we cannot verify use Copy only. No paste buffer is needed.
    sealed class DictationTarget
    {
        readonly IntPtr window, field;
        readonly uint thread, process;
        readonly string kind;

        DictationTarget(IntPtr window, IntPtr field, uint thread, uint process, string kind)
        {
            this.window = window;
            this.field = field;
            this.thread = thread;
            this.process = process;
            this.kind = kind;
        }

        internal static IntPtr Foreground { get { return GetForegroundWindow(); } }
        internal static uint ClipboardVersion { get { return GetClipboardSequenceNumber(); } }

        internal static DictationTarget Capture()
        {
            IntPtr window = Foreground;
            uint process;
            uint thread = GetWindowThreadProcessId(window, out process);
            IntPtr field = Focus(window, thread);
            uint fieldProcess;
            if (field == IntPtr.Zero || GetWindowThreadProcessId(field, out fieldProcess) != thread || fieldProcess != process) { return null; }
            string kind = ClassName(field);
            if (kind == null || !UserProcess(process) || !Writable(field)) { return null; }
            return new DictationTarget(window, field, thread, process, kind);
        }

        internal bool Insert(string text)
        {
            uint owner;
            if (Focus(window, thread) != field || GetWindowThreadProcessId(field, out owner) != thread || owner != process ||
                ClassName(field) != kind || !UserProcess(process) || !Writable(field) || Focus(window, thread) != field) { return false; }
            UIntPtr result;
            // EM_REPLACESEL with undo. The recipient is the verified HWND even if focus changes after the last check.
            return ReplaceSelection(field, 0xC2, new IntPtr(1), text, 0x23, 200, out result) != IntPtr.Zero;
        }

        static IntPtr Focus(IntPtr window, uint thread)
        {
            var gui = new GuiThread { size = Marshal.SizeOf(typeof(GuiThread)) };
            if (thread == 0 || Foreground != window || !GetGUIThreadInfo(thread, ref gui) || gui.active != window ||
                (gui.flags & 0x1E) != 0 || GetAncestor(gui.focus, 2) != window) { return IntPtr.Zero; }
            return gui.focus;
        }

        static string ClassName(IntPtr field)
        {
            if (!IsWindowUnicode(field)) { return null; }
            var name = new StringBuilder(128);
            if (GetClassName(field, name, name.Capacity) == 0) { return null; }
            string kind = name.ToString().ToUpperInvariant();
            return kind == "EDIT" || kind == "RICHEDIT50W" || kind == "RICHEDIT20W" || kind == "RICHEDITD2DPT" ||
                kind.StartsWith("WINDOWSFORMS10.EDIT.", StringComparison.Ordinal) ? kind : null;
        }

        static bool Writable(IntPtr field)
        {
            int style = GetWindowLong(field, -16);
            UIntPtr mask;
            // ES_READONLY, ES_PASSWORD, and the Rich Edit password character.
            return style != 0 && (style & 0x820) == 0 && IsWindowEnabled(field) && IsWindowVisible(field) &&
                QueryEdit(field, 0xD2, IntPtr.Zero, IntPtr.Zero, 0x23, 100, out mask) != IntPtr.Zero && mask == UIntPtr.Zero;
        }

        static bool UserProcess(uint pid)
        {
            IntPtr process = OpenProcess(0x1000, false, pid); // Query limited information.
            if (process == IntPtr.Zero) { return false; }
            try
            {
                IntPtr token;
                if (!OpenProcessToken(process, 8, out token)) { return false; }
                try
                {
                    int elevated, length;
                    return GetTokenInformation(token, 20, out elevated, 4, out length) && elevated == 0;
                }
                finally { CloseHandle(token); }
            }
            finally { CloseHandle(process); }
        }

        // Explicit Copy Last uses no version check. Automatic copy never erases a newer user copy.
        internal static bool Copy(string text, IntPtr owner, uint? version)
        {
            if (String.IsNullOrWhiteSpace(text) || text.Length > 6000 || text.IndexOf('\0') >= 0) { return false; }
            char[] chars = (text + "\0").ToCharArray();
            IntPtr buffer = GlobalAlloc(2, new UIntPtr((uint)(chars.Length * 2)));
            if (buffer == IntPtr.Zero) { return false; }
            try
            {
                IntPtr bytes = GlobalLock(buffer);
                if (bytes == IntPtr.Zero) { return false; }
                try { Marshal.Copy(chars, 0, bytes, chars.Length); }
                finally { GlobalUnlock(buffer); }
                if (!OpenClipboard(owner)) { return false; }
                try
                {
                    if (version.HasValue && ClipboardVersion != version.Value) { return false; }
                    if (!EmptyClipboard() || SetClipboardData(13, buffer) == IntPtr.Zero) { return false; }
                    buffer = IntPtr.Zero; // The system owns the memory now.
                    return true;
                }
                finally { CloseClipboard(); }
            }
            finally { if (buffer != IntPtr.Zero) { GlobalFree(buffer); } }
        }

        [StructLayout(LayoutKind.Sequential)]
        struct GuiThread
        {
            public int size;
            public uint flags;
            public IntPtr active, focus, capture, menuOwner, moveSize, caret;
            public int left, top, right, bottom;
        }

        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GuiThread info);
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint kind);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
        [DllImport("user32.dll")] static extern bool IsWindowUnicode(IntPtr window);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int count);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr window, int index);
        [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode)]
        static extern IntPtr ReplaceSelection(IntPtr window, uint message, IntPtr first, string second, uint flags, uint timeout, out UIntPtr result);
        [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW")]
        static extern IntPtr QueryEdit(IntPtr window, uint message, IntPtr first, IntPtr second, uint flags, uint timeout, out UIntPtr result);
        [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint id);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
        [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int kind, out int value, int size, out int length);
        [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
        [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr window);
        [DllImport("user32.dll")] static extern bool EmptyClipboard();
        [DllImport("user32.dll")] static extern bool CloseClipboard();
        [DllImport("user32.dll")] static extern IntPtr SetClipboardData(uint format, IntPtr data);
        [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint flags, UIntPtr size);
        [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr data);
        [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr data);
        [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr data);
    }
}
