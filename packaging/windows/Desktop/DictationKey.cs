using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace PiPocket
{
    // Do not consume or keep input. Match one binding in an eligible view or with the global opt-in.
    sealed class DictationKey : IDisposable
    {
        const int TapMs = 300;
        // Bit order matches the saved key format in controller/dictation/keys.mjs.
        static readonly int[] ModifierKeys = { 0xA2, 0xA3, 0xA4, 0xA5, 0x5B, 0x5C, 0xA0, 0xA1 };
        static readonly string[] ModifierNames = { "ControlLeft", "ControlRight", "AltLeft", "AltRight",
            "MetaLeft", "MetaRight", "ShiftLeft", "ShiftRight" };
        const int Ctrl = 3, Shift = 0xC0;

        readonly Func<object> front;
        readonly Func<string[]> preference;
        readonly Action<object, string> send;
        readonly Func<bool> fixture;
        readonly Hook handler;
        readonly IntPtr hook;
        readonly Timer hold = new Timer { Interval = TapMs };
        object target;
        IntPtr foreground;
        string scope, keySetting, mode;
        int key, modifiers, activeModifiers;
        uint pressedAt;
        bool held, legacy;

        public DictationKey(Func<object> front, Func<string[]> preference, Action<object, string> send, Func<bool> fixture)
        {
            this.front = front;
            this.preference = preference;
            this.send = send;
            this.fixture = fixture;
            hold.Tick += delegate
            {
                hold.Stop();
                if (target == null || !SameTarget(front())) { Reset(); return; }
                var prefs = preference();
                if (keySetting == prefs[0] && mode == prefs[1])
                {
                    held = true;
                    send(target, "hold");
                }
            };
            handler = OnKey;
            hook = SetWindowsHookEx(13, handler, GetModuleHandle(null), 0);
        }

        public bool Installed { get { return hook != IntPtr.Zero; } }

        static string Scope(object route)
        {
            var page = route as PocketWindow;
            return page == null ? null : page.DictationKeyScope;
        }

        bool SameTarget(object route)
        {
            return ReferenceEquals(target, route) && scope == Scope(route) && foreground == DictationTarget.Foreground;
        }

        static bool Pressed(int key) { return GetAsyncKeyState(key) < 0; }

        static bool AnotherKeyDown(int except)
        {
            // Do not remember typing. Only ask whether a non-modifier was already down when the chord started.
            for (int vk = 8; vk < 0xFF; vk++)
            {
                if (vk == except || (vk >= 0x10 && vk <= 0x12) || Array.IndexOf(ModifierKeys, vk) >= 0) { continue; }
                if (Pressed(vk)) { return true; }
            }
            return false;
        }

        void SetBinding(string value)
        {
            keySetting = value;
            modifiers = key = 0;
            legacy = value == "primary-shift-d";
            if (legacy) { key = 'D'; return; }
            if (value == "default") { modifiers = 2; return; } // Right Ctrl
            if (string.IsNullOrEmpty(value) || value == "none") { return; }

            foreach (string part in value.Split('+'))
            {
                int slot = Array.IndexOf(ModifierNames, part);
                int function;
                if (slot >= 0) { modifiers |= 1 << slot; }
                else if (part == "Space") { key = 0x20; }
                else if (part.Length == 4 && part.StartsWith("Key", StringComparison.Ordinal)) { key = part[3]; }
                else if (part.Length == 6 && part.StartsWith("Digit", StringComparison.Ordinal)) { key = part[5]; }
                else if (part.StartsWith("F", StringComparison.Ordinal) && int.TryParse(part.Substring(1), out function) && function >= 1 && function <= 24) { key = 0x6F + function; }
                else { modifiers = key = 0; return; }
            }
        }

        IntPtr OnKey(int code, IntPtr message, IntPtr data)
        {
            if (code >= 0)
            {
                try { Update(message.ToInt32(), data); }
                catch (InvalidOperationException) { Reset(); }
            }
            return CallNextHookEx(hook, code, message, data);
        }

        void Update(int message, IntPtr data)
        {
            object route = front();
            if (route == null) { Interrupt(); return; }
            bool press = message == 0x100 || message == 0x104;
            bool release = message == 0x101 || message == 0x105;
            if (!press && !release) { return; }
            var page = route as PocketWindow;
            if ((Marshal.ReadInt32(data, 8) & 0x10) != 0 && !(page == null ? fixture() : page.DictationUsesFixture))
            {
                // An injected event must not turn a pending real press into a dictation.
                Interrupt();
                return;
            }

            int vk = Marshal.ReadInt32(data);
            if (release && vk == 0x1B && !Pressed(0x10) && !Pressed(0x11) && !Pressed(0x12) && !Pressed(0x5B) && !Pressed(0x5C))
            {
                send(route, "escape");
                Reset();
                return;
            }
            uint at = unchecked((uint)Marshal.ReadInt32(data, 12));
            var prefs = preference();
            if (target != null && (!SameTarget(route) || keySetting != prefs[0] || mode != prefs[1])) { Interrupt(); }
            if (keySetting != prefs[0]) { SetBinding(prefs[0]); }
            if (key == 0 && modifiers == 0) { return; }

            int slot = Array.IndexOf(ModifierKeys, vk);
            int bit = slot < 0 ? 0 : 1 << slot;
            // A low-level hook runs before Windows changes the key's asynchronous state.
            bool newPress = press && !Pressed(vk);

            if (target != null)
            {
                if (newPress) { Interrupt(); }
                else if (release && ((key != 0 && vk == key) || (activeModifiers & bit) != 0))
                {
                    if (held) { send(target, "release"); }
                    else if (mode == "tap" || (mode == "both" && unchecked(at - pressedAt) < TapMs)) { send(target, "toggle"); }
                    Reset();
                }
                return;
            }

            if (!newPress || (key != 0 ? vk != key : (modifiers & bit) == 0)) { return; }
            int actual = bit;
            for (int i = 0; i < ModifierKeys.Length; i++) { if (Pressed(ModifierKeys[i])) { actual |= 1 << i; } }
            // Right Alt is never a binding on Windows. Its modifier event disqualifies a Ctrl tap on AltGr layouts.
            bool match = legacy ? (actual & ~(Ctrl | Shift)) == 0 && (actual & Ctrl) != 0 && (actual & Shift) != 0
                : actual == modifiers;
            if (!match || AnotherKeyDown(vk)) { return; }

            target = route;
            scope = Scope(route);
            foreground = DictationTarget.Foreground;
            if (page != null) { page.Deactivate += LostFocus; }
            activeModifiers = actual;
            pressedAt = at;
            mode = prefs[1];
            if (mode != "tap") { hold.Start(); }
        }

        void LostFocus(object sender, EventArgs args) { Interrupt(); }

        void Interrupt()
        {
            if (held && target != null && Scope(target) == scope) { send(target, "interrupt"); }
            Reset();
        }

        void Reset()
        {
            hold.Stop();
            var page = target as PocketWindow;
            if (page != null) { page.Deactivate -= LostFocus; }
            target = null;
            scope = null;
            foreground = IntPtr.Zero;
            held = false;
        }

        public void Dispose()
        {
            if (hook != IntPtr.Zero) { UnhookWindowsHookEx(hook); }
            Reset();
            hold.Dispose();
        }

        delegate IntPtr Hook(int code, IntPtr message, IntPtr data);
        [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, Hook handler, IntPtr module, uint thread);
        [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
        [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
        [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
    }

    sealed partial class PocketWindow
    {
        internal string DictationKeyScope { get { return dictationScope; } }
        // The installed runner can inject input only in the existing isolated loopback PCM fixture.
        internal bool DictationUsesFixture { get { return host.DictationFixture(origin) != null; } }
    }
}
