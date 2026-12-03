// Pi Pocket.exe: the Windows desktop app. A notification area icon and a WebView2 window around a `pi-pocket.js --desktop` launcher.
//
// build.ps1 compiles it with the .NET Framework 4.x compiler that every Windows 10 and 11 has, so this is C# 5.
// The owner token goes only in a header of a request to this PC: never on a command line, in a title, or in the log.
// A newer pi-pocket package replaces nothing here, so this app uses only --desktop, launcher-running.json,
// /api/pocket/info, /api/sign-in-link, and /api/restart.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;

[assembly: AssemblyTitle("Pi Pocket")]
[assembly: AssemblyProduct("Pi Pocket")]
[assembly: AssemblyDescription("Pi Pocket")]
[assembly: AssemblyCompany("Tanner Middleton")]
[assembly: AssemblyCopyright("Copyright (c) 2026 Tanner Middleton. MIT License.")]
[assembly: AssemblyVersion(PiPocket.Program.NumericVersion)]
[assembly: AssemblyFileVersion(PiPocket.Program.NumericVersion)]
[assembly: AssemblyInformationalVersion(PiPocket.Program.Version)]

namespace PiPocket
{
    static class Native
    {
        public const int JobObjectExtendedLimitInformation = 9;
        public const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
        public const int ASFW_ANY = -1;
        public const int SW_RESTORE = 9;

        [StructLayout(LayoutKind.Sequential)]
        public struct IO_COUNTERS
        {
            public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
            public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass, SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
        }

        public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr CreateJobObject(IntPtr attributes, string name);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool SetInformationJobObject(IntPtr job, int infoClass,
            ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int length);

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

        [DllImport("kernel32.dll")]
        public static extern bool CloseHandle(IntPtr handle);

        [DllImport("kernel32.dll")]
        public static extern IntPtr GetCurrentProcess();

        [DllImport("user32.dll")]
        public static extern bool AllowSetForegroundWindow(int processId);

        [DllImport("user32.dll")]
        public static extern bool SetForegroundWindow(IntPtr window);

        [DllImport("user32.dll")]
        public static extern bool ShowWindow(IntPtr window, int command);

        [DllImport("user32.dll")]
        public static extern bool IsIconic(IntPtr window);

        [DllImport("user32.dll")]
        public static extern bool IsWindowVisible(IntPtr window);

        [DllImport("user32.dll")]
        public static extern IntPtr GetWindow(IntPtr window, uint command);

        [DllImport("user32.dll")]
        public static extern bool EnumWindows(EnumWindowsProc each, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr window, out int processId);
    }

    static class Program
    {
        // build.ps1 puts the installer's version in place of these.
        public const string Version = "0.0.0-dev";
        public const string NumericVersion = "0.0.0.0";
        const string MutexName = @"Local\Pi Pocket desktop app";
        public const string OpenEventName = @"Local\Pi Pocket desktop app: open";
        public const string QuitEventName = @"Local\Pi Pocket desktop app: quit";

        [STAThread]
        static int Main(string[] args)
        {
            bool newSession = args.Length == 1 && BridgeProtocol.IsNewLink(args[0]);
            if (!newSession && Array.Exists(args, each => each.StartsWith("pi-pocket:", StringComparison.OrdinalIgnoreCase))) { return 0; }
            bool hidden = Array.IndexOf(args, "--hidden") >= 0 || Array.IndexOf(args, "--toast-server") >= 0;
            bool login = Array.IndexOf(args, "--login") >= 0;
            bool quit = Array.IndexOf(args, "--quit") >= 0;
            bool first, madeIntent;

            using (Mutex mutex = new Mutex(true, MutexName, out first))
            using (EventWaitHandle newEvent = new EventWaitHandle(false, EventResetMode.AutoReset,
                BridgeProtocol.NewEventName, out madeIntent, BridgeProtocol.IntentAccess))
            {
                if (quit)
                {
                    return first ? 0 : Signal(QuitEventName);
                }

                if (!first)
                {
                    // The running one opens its window. This process got the click, so it may hand the foreground on.
                    if (!hidden && !login)
                    {
                        Native.AllowSetForegroundWindow(Native.ASFW_ANY);
                        if (newSession) { newEvent.Set(); } else { Signal(OpenEventName); }
                    }

                    return 0;
                }

                if (DesktopUpdates.TakeStagedUpdate(hidden || login))
                {
                    return 0;
                }

                NoticesWindows.SetAppIdentity();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.OleRequired();
                TrayApp app = new TrayApp(hidden, login, newEvent);
                if (newSession) { newEvent.Set(); }
                Application.Run(app);
                GC.KeepAlive(mutex);

                return 0;
            }
        }

/// Same order as CompareVersions in pi-pocket.iss.
        public static int CompareVersions(string a, string b)
        {
            string[] left = a.Split('+')[0].Split(new char[] { '-' }, 2);
            string[] right = b.Split('+')[0].Split(new char[] { '-' }, 2);
            string[] leftCore = left[0].Split('.');
            string[] rightCore = right[0].Split('.');

            for (int index = 0; index < 3; index++)
            {
                long x = index < leftCore.Length ? Number(leftCore[index]) : 0;
                long y = index < rightCore.Length ? Number(rightCore[index]) : 0;

                if (x != y)
                {
                    return x < y ? -1 : 1;
                }
            }

            if (left.Length == 1 || right.Length == 1)
            {
                return left.Length == right.Length ? 0 : (left.Length == 1 ? 1 : -1);
            }

            string[] leftPre = left[1].Split('.');
            string[] rightPre = right[1].Split('.');

            for (int index = 0; index < Math.Max(leftPre.Length, rightPre.Length); index++)
            {
                if (index >= leftPre.Length || index >= rightPre.Length)
                {
                    return index >= leftPre.Length ? -1 : 1;
                }

                string x = leftPre[index];
                string y = rightPre[index];
                int order = Digits(x) && Digits(y)
                    ? Number(x).CompareTo(Number(y))
                    : string.CompareOrdinal(x, y);

                if (order != 0)
                {
                    return order < 0 ? -1 : 1;
                }
            }

            return 0;
        }

        static bool Digits(string text)
        {
            if (text.Length == 0)
            {
                return false;
            }

            foreach (char each in text)
            {
                if (each < '0' || each > '9')
                {
                    return false;
                }
            }

            return true;
        }

        static long Number(string text)
        {
            long value;

            return long.TryParse(text, System.Globalization.NumberStyles.None,
                System.Globalization.CultureInfo.InvariantCulture, out value) ? value : 0;
        }

        static int Signal(string name)
        {
            try
            {
                using (EventWaitHandle signal = EventWaitHandle.OpenExisting(name))
                {
                    signal.Set();
                }

                return 0;
            }
            catch (Exception)
            {
                // The other one is just starting or stopping.
                return 1;
            }
        }
    }

    // The host owns the only writer. Never let slow disk IO or launcher output block the UI.
    sealed class LauncherLog
    {
        const int Limit = 2 * 1024 * 1024;
        readonly BlockingCollection<string> pending = new BlockingCollection<string>(128);
        readonly string file, old;
        readonly Thread writer;

        public LauncherLog(string file)
        {
            this.file = file;
            old = Path.Combine(Path.GetDirectoryName(file), "launcher.old.log");
            writer = new Thread(Write) { IsBackground = true };
            writer.Start();
        }

        public void Append(string line)
        {
            if (line.Length > 2048) { return; }
            try { pending.TryAdd(line); }
            catch (InvalidOperationException) { } // The app is closing.
        }

        void Write()
        {
            foreach (string line in pending.GetConsumingEnumerable())
            {
                try
                {
                    byte[] bytes = Encoding.UTF8.GetBytes(line + "\n");
                    var current = new FileInfo(file);
                    if (current.Exists && current.Length > Limit) { current.Delete(); }
                    else if (current.Exists && current.Length + bytes.Length > Limit)
                    {
                        if (File.Exists(old)) { File.Replace(file, old, null); }
                        else { File.Move(file, old); }
                    }
                    using (var output = new FileStream(file, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete))
                    {
                        output.Write(bytes, 0, bytes.Length);
                    }
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }

        public void Finish()
        {
            pending.CompleteAdding();
            writer.Join(1000);
        }
    }

    sealed partial class TrayApp : ApplicationContext
    {
        readonly string appDir = Path.GetDirectoryName(Application.ExecutablePath);
        readonly string logFile;
        readonly LauncherLog launcherLog;
        readonly NotifyIcon tray = new NotifyIcon();
        readonly Control ui = new Control();
        readonly EventWaitHandle openEvent;
        readonly EventWaitHandle quitEvent;
        IntPtr job = IntPtr.Zero;
        Process launcher;
        Process edge;
        string url;
        bool ready;
        bool openWhenReady;
        readonly bool loginLaunch;
        volatile bool quitting;
        bool edgeFallback;
        PocketWindow window, lastPageWindow;
        readonly List<PocketWindow> popups = new List<PocketWindow>();
        internal readonly BridgeWindows Bridge;
        readonly Icon appIcon;
        readonly Icon baseIcon;
        Icon dottedIcon;
        int badge;

        public TrayApp(bool hidden, bool login, EventWaitHandle newEvent)
        {
            logFile = Path.Combine(appDir, "launcher.log");
#if DESKTOP_RECOVERY_SMOKE
            if (DiagnosticFixture)
            {
                logFile = Path.Combine(Path.GetFullPath(Environment.GetEnvironmentVariable("PI_POCKET_DESKTOP_STATE")), "launcher.log");
            }
#endif
            launcherLog = new LauncherLog(logFile);
            loginLaunch = login && !hidden;
            openWhenReady = !hidden && !login;
            // The handle that BeginInvoke needs, made on this thread.
            ui.CreateControl();
            GC.KeepAlive(ui.Handle);

            string icon = Path.Combine(appDir, "pi-pocket.ico");
            appIcon = File.Exists(icon)
                ? new Icon(icon, SystemInformation.IconSize)
                : Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            // The notification area keeps its own status icon, independent of the window artwork.
            using (Stream trayArtwork = typeof(TrayApp).Assembly.GetManifestResourceStream("PiPocket.Tray.ico"))
            {
                baseIcon = new Icon(trayArtwork, SystemInformation.SmallIconSize);
            }
            tray.Icon = baseIcon;
            tray.Text = "Pi Pocket (starting)";
            Bridge = new BridgeWindows(this);
            MakeTrayMenu();
            tray.MouseClick += delegate (object sender, MouseEventArgs e)
            {
                if (e.Button == MouseButtons.Left)
                {
                    OpenWindow();
                }
            };
            tray.Visible = true;
            StartWindowActions();

            openEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Program.OpenEventName);
            quitEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Program.QuitEventName);
            Thread listener = new Thread(delegate ()
            {
                for (;;)
                {
                    switch (WaitHandle.WaitAny(new[] { openEvent, quitEvent, newEvent }))
                    {
                        case 0: OnUi(delegate { OpenWindow(); }); break;
                        case 1: OnUi(delegate { Quit(unattended: true); }); return; // Setup and uninstall use --quit.
                        case 2:
                            OnUi(delegate
                            {
                                Log("Received a Windows New Session request.");
                                Bridge.NewSession();
                            });
                            break;
                    }
                }
            });
            listener.IsBackground = true;
            listener.Start();

            OnUi(StartShell);
        }

        internal void OnUi(MethodInvoker action)
        {
            try
            {
                ui.BeginInvoke(action);
            }
            catch (InvalidOperationException)
            {
                // The app is closing.
            }
        }

        // Host messages are fixed text or typed values such as an exit code, never exception messages.
        internal void Log(string line) { launcherLog.Append(line); }

        void ReadLauncher(StreamReader stream, LocalStartup startup, LocalLaunch wanted)
        {
            // Keep only a short prefix. Even an unterminated line must not grow the reader's memory.
            var line = new StringBuilder(512);
            var buffer = new char[2048];
            try
            {
                using (stream)
                {
                    int count;
                    while ((count = stream.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        for (int i = 0; i < count; i++)
                        {
                            if (buffer[i] == '\n') { LauncherLine(line.ToString().Trim(), startup, wanted); line.Clear(); }
                            else if (line.Length < 512) { line.Append(buffer[i]); }
                        }
                    }
                    if (line.Length > 0) { LauncherLine(line.ToString().Trim(), startup, wanted); }
                }
            }
            catch (IOException) { }
            finally { startup.Readers.Signal(); }
        }

        void LauncherLine(string line, LocalStartup startup, LocalLaunch wanted)
        {
            // Classify known launcher messages; never write any part of the child output itself.
            string status;
            if (line.StartsWith("✓ Pi Pocket is ready at ", StringComparison.Ordinal)) { status = "ready"; }
            else if (line == "↻ Restarting the server…") { status = "restarting"; }
            else if (line == "✓ Server restarted. Running work continues.") { status = "restarted"; }
            else if (line.StartsWith("The server stopped (", StringComparison.Ordinal)) { status = "retrying"; }
            else if (line.StartsWith("Going back to the version before the update failed:", StringComparison.Ordinal)) { status = "rollback-failed"; }
            else if (line.Contains("so Pi Pocket went back to ")) { status = "rollback"; }
            else if (line == "Pi Pocket could not start (see above)." || line.StartsWith("Could not run the server:", StringComparison.Ordinal)) { status = "startup-failed"; }
            else if (line.Contains("EADDRINUSE") || line.Contains("Port " + wanted.Port + " is already in use")) { status = "port-in-use"; }
            else if (wanted.Access == "tailscale" && line.StartsWith("Tailscale is not connected on this machine.", StringComparison.Ordinal)) { status = "tailscale-disconnected"; }
            else if (wanted.Access == "cloudflare" && line.StartsWith("cloudflared is not installed.", StringComparison.Ordinal)) { status = "cloudflared-missing"; }
            else { return; }

            if (status == "port-in-use" || status == "tailscale-disconnected" || status == "cloudflared-missing") { startup.Failure = status; }
            Log("Server: " + status + ".");
            if (status == "restarting" || status == "restarted" || status == "retrying" || status == "rollback" || status == "rollback-failed")
            {
                // Call is thread-safe. Do not queue callbacks on the UI thread to report child output.
                ShellController current = controller;
                if (current != null && !quitting) { current.Call("host.report", new { @event = "diagnostics.server", data = status }); }
            }
        }

/// Setup writes app\setup-finished.txt after it copied the package: without it, the copy stopped. An older package
/// than this app is one Setup did not replace: an older launcher refuses --desktop.
        string[] PackageProblem(out string reason)
        {
            reason = null;
            string folder = Path.Combine(appDir, @"app\node_modules\pi-pocket");
            string again = "Run Pi Pocket Setup " + Program.Version + " again. Your sessions and settings stay.";
            string version = null;

            try
            {
                if (File.Exists(Path.Combine(folder, @"bin\pi-pocket.js")))
                {
                    Dictionary<string, object> manifest = new JavaScriptSerializer()
                        .Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(folder, "package.json")));
                    object value;
                    version = manifest.TryGetValue("version", out value) ? value as string : null;
                }
            }
            catch (Exception)
            {
                version = null;
            }

            string marker = Path.Combine(appDir, @"app\setup-finished.txt");
            if (version == null || !File.Exists(marker))
            {
                reason = "Pi Pocket is not fully installed.";
                return new string[]
                {
                    "Pi Pocket is not fully installed: Setup did not finish putting the pi-pocket package in " +
                        folder + ".",
                    again
                };
            }

            string minimum = DesktopUpdates.RuntimeFloor(marker);
            if (!string.Equals(minimum, "0.0.0-dev") && Program.CompareVersions(version, minimum) < 0)
            {
                reason = "The installed pi-pocket package is older than this app.";
                return new string[]
                {
                    "The pi-pocket package of Pi Pocket is version " + version + ", older than this app (" +
                        minimum + ").",
                    "Setup did not finish putting the package in place, so Pi Pocket cannot start. " + again
                };
            }

            return null;
        }

        void StartLauncher(LocalLaunch wanted)
        {
            string node = Path.Combine(appDir, @"node\node.exe");
            string script = Path.Combine(appDir, @"app\node_modules\pi-pocket\bin\pi-pocket.js");

            if (!File.Exists(node) || !File.Exists(script))
            {
                throw new FileNotFoundException("Pi Pocket is not fully installed. Run Setup again.", script);
            }

            ProcessStartInfo start = new ProcessStartInfo(node, Quote(script) + " --desktop --data " + Quote(wanted.Data) +
                " --cwd " + Quote(wanted.Folder) + " --port " + wanted.Port.ToString(System.Globalization.CultureInfo.InvariantCulture) +
                " --access " + Quote(wanted.Access));
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.RedirectStandardInput = true;
            start.RedirectStandardOutput = true;
            start.RedirectStandardError = true;
            start.StandardOutputEncoding = Encoding.UTF8;
            start.StandardErrorEncoding = Encoding.UTF8;
            start.WorkingDirectory = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            start.EnvironmentVariables["NPM_CONFIG_PREFIX"] = Path.Combine(appDir, "app");
            start.EnvironmentVariables["NPM_CONFIG_CACHE"] = Path.Combine(appDir, "npm-cache");
            start.EnvironmentVariables["NPM_CONFIG_UPDATE_NOTIFIER"] = "false";
            start.EnvironmentVariables["NO_COLOR"] = "1";
            start.EnvironmentVariables["PATH"] = Path.Combine(appDir, "node") + ";" + Path.Combine(appDir, "app") + ";" +
                start.EnvironmentVariables["PATH"];

            localJob = CreateProcessJob();
            int launch = ++localLaunch;
            pendingLocalExit = 0;
            var startup = new LocalStartup();
            launcherSettings = wanted;
            launcherStartup = startup;
            launcher = new Process { StartInfo = start, EnableRaisingEvents = true };
            launcher.Exited += delegate (object sender, EventArgs args)
            {
                Process ended = (Process)sender;
                // Exited can fire synchronously while HasExited is read. Do not re-enter launcherGate.
                Task.Run(() => LauncherExited(ended, launch));
            };
            try { launcher.Start(); }
            catch
            {
                ClearLauncher();
                throw;
            }
            // Each launcher gets its own job. A retry must not inherit any processes left by the old one.
            AssignToJob(localJob, launcher);
            StreamReader standardOutput = launcher.StandardOutput, standardError = launcher.StandardError;
            new Thread(() => ReadLauncher(standardOutput, startup, wanted)) { IsBackground = true }.Start();
            new Thread(() => ReadLauncher(standardError, startup, wanted)) { IsBackground = true }.Start();
        }

        static IntPtr CreateProcessJob()
        {
            IntPtr handle = Native.CreateJobObject(IntPtr.Zero, null);
            if (handle == IntPtr.Zero) { throw new Win32Exception(); }
            Native.JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new Native.JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = Native.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

            if (!Native.SetInformationJobObject(handle, Native.JobObjectExtendedLimitInformation, ref info,
                Marshal.SizeOf(typeof(Native.JOBOBJECT_EXTENDED_LIMIT_INFORMATION))))
            {
                var error = new Win32Exception();
                Native.CloseHandle(handle);
                throw error;
            }
            return handle;
        }

        void AssignToJob(IntPtr handle, Process process)
        {
            if (!Native.AssignProcessToJobObject(handle, process.Handle))
            {
                Log("Could not add process " + process.Id + " to the job (error " + Marshal.GetLastWin32Error() + ").");
            }
        }

        // Edge's fallback window has a separate lifetime from the local launcher.
        void AddToJob(Process process)
        {
            if (job == IntPtr.Zero) { job = CreateProcessJob(); }
            AssignToJob(job, process);
        }

        async void WarnLauncherExit(int launch, int code, string problem)
        {
            if (quitting || pendingLocalExit != launch || controller == null) { return; }
            try
            {
                var data = new Dictionary<string, object> { { "launch", launch }, { "status", code }, { "signal", false } };
                if (problem != null) { data["problem"] = problem; }
                var notice = await controller.Call("host.report", new { @event = "local.launcherExit", data });
                if (!quitting && pendingLocalExit == launch && true.Equals(notice))
                {
                    Bridge.Notices.LauncherStopped(
                        () => ShellAction("local.log"),
                        () => ShellAction("home.local.startNow", new { launch = launch }),
                        () => OpenSettings("home"));
                }
            }
            catch (InvalidOperationException) { }
        }

        void Quit(bool unattended = false)
        {
            if (quitting || (!unattended && !ConfirmRunnerQuit())) { return; }
            if (quitting) { return; } // An unattended Quit can arrive while the dialog is open.

            quitting = true;
            tray.Visible = false;
            Stop();
        }

        void Stop()
        {
            StopUiHeartbeat();
            if (windowHotkey != null) { windowHotkey.Dispose(); windowHotkey = null; }
            if (historyButtons != null) { historyButtons.Dispose(); historyButtons = null; }
            StopDictation();
            ShellController ownedController = controller;
            if (ownedController != null) { ownedController.Dispose(); }
            if (settings != null) { settings.Dispose(); }
            CloseWindows();
            Thread stop = new Thread(delegate ()
            {
                try
                {
                    StopLocal();
                }
                catch (Exception)
                {
                    // The job ends what is left.
                }

                if (ownedController != null) { ownedController.WaitForExit(); }
                launcherLog.Finish();
                OnUi(Exit);
            });
            stop.IsBackground = true;
            stop.Start();
        }

        void Exit()
        {
            quitting = true;
            CloseWindows();
            tray.Visible = false;
            tray.Dispose();
            Bridge.Dispose();
            if (dottedIcon != null) { dottedIcon.Dispose(); }
            if (themedTrayIcon != null) { themedTrayIcon.Dispose(); }
            baseIcon.Dispose();
            appIcon.Dispose();
            ExitThread();
        }

        internal async void OpenWindow()
        {
            if (quitting)
            {
                return;
            }

            Report("diagnostics.action", "window.open");
            if (!ready)
            {
                openWhenReady = true;
                OpenSettings("home");
                return;
            }

            if (edgeFallback)
            {
                OpenEdge();

                return;
            }

            if (window != null)
            {
                window.ShowWindow();

                return;
            }

            PocketWindow made = MakePageWindow(pageAddress, Path.Combine(appDir, "window-bounds.txt"), SessionWebProfile);
            made.ShowWindow();
            await LoadPage(made, pageAddress, signIn: localPage);
        }

        async Task LoadPage(PocketWindow made, string target, bool signIn = false)
        {
            try
            {
                await made.Initialize();
                if (quitting || !made.IsCurrent) { return; }
                int token = made.RecoveryEpoch;
                if (signIn)
                {
                    string address = url;
                    LocalListener server = local;
                    target = await Task.Run(() => LocalSignInAddress(address, server));
                }
                if (!quitting) { made.NavigateInitial(target, token); }
            }
            catch (WebView2RuntimeNotFoundException)
            {
                if (made.IsCurrent && made.IsMain && !quitting)
                {
                    CloseWindows();
                    edgeFallback = true;
                    Log("The WebView2 Runtime is missing. Opening Pi Pocket in Microsoft Edge instead.");
                    OpenEdge();
                }
            }
            catch (Exception error)
            {
                if (!quitting && made.IsCurrent)
                {
                    Log("Could not open the WebView2 window (" + error.GetType().Name + ").");
                    made.InitializationFailed();
                }
            }
        }

        PocketWindow MakePageWindow(string address, string boundsFile, ShellWebProfile profile, int attempt = 0)
        {
            PocketWindow made = new PocketWindow(this, address, appIcon, boundsFile, profile, attempt);
            if (made.IsMain) { window = made; }
            else
            {
                popups.Add(made);
                made.FormClosed += delegate
                {
                    int generation = pageGeneration;
                    OnUi(delegate { if (generation == pageGeneration && window == null && popups.Count == 0 && (settings == null || !settings.Visible)) { Quit(); } });
                };
            }
            made.Activated += delegate
            {
                if (popups.Remove(made)) { popups.Add(made); }
                lastPageWindow = made;
                ReportPage(made);
            };
            made.Disposed += delegate
            {
                if (window == made) { window = null; }
                if (lastPageWindow == made) { lastPageWindow = null; }
                if (settingsPage == made) { ClearSettingsHistory(); }
                popups.Remove(made);
                ReportPage(RecoveryTarget);
            };
            return made;
        }

        internal async void RecreatePage(PocketWindow previous, string entry, string target, string boundsFile, int attempt)
        {
            if (quitting || !previous.IsCurrent) { return; }
            bool shown = previous.Visible;
            bool focused = previous.IsForeground;
            bool selected = RecoveryTarget == previous;
            if (settingsPage == previous) { ClearSettingsHistory(); }
            PocketWindow made = MakePageWindow(entry, boundsFile, previous.Profile, attempt);
            made.CopyWindowState(previous);
            popups.Remove(previous);
            bool keepingProfile = made.TakeProfileFrom(previous);
            if (selected) { lastPageWindow = made; }
            if (focused) { made.ShowWindow(); }
            else if (shown) { made.ShowInBackground(); }
            else { GC.KeepAlive(made.Handle); }
            if (keepingProfile) { previous.Hide(); }
            ReportPage(made);
            await LoadPage(made, target);
        }

        PocketWindow ActivePocketWindow
        {
            get { return Form.ActiveForm as PocketWindow ?? window ?? (popups.Count > 0 ? popups[popups.Count - 1] : null); }
        }

        async Task NewSessionWindow()
        {
            if (!ready || quitting) { return; }
            PocketWindow made = MakePageWindow(pageAddress, null, SessionWebProfile);
            made.ShowWindow();
            await LoadPage(made, pageAddress);
        }

        internal async void NewWindowRequested(PocketWindow opener, CoreWebView2NewWindowRequestedEventArgs args)
        {
            args.Handled = true;
            if (quitting || !opener.IsCurrent) { return; }

            // Ctrl/Shift-click also requests a popup. A session link keeps the app's sign-in
            // even when other server pop-outs are set to open in the browser.
            if (!PocketWindow.IsServerAddress(args.Uri, url) || (WindowPrefs.externalPages && !opener.IsSessionLink(args.Uri)))
            {
                if (args.IsUserInitiated) { OpenInDefaultBrowser(args.Uri); }
                return;
            }

            CoreWebView2Deferral deferral = args.GetDeferral();
            PocketWindow popup = null;

            try
            {
                popup = MakePageWindow(pageAddress, null, opener.Profile);
                popup.PrepareRecoveryAddress(args.Uri);
                popup.ShowWindow();
                await popup.Initialize();

                if (!quitting && popup.IsCurrent)
                {
                    // It must share the same environment and profile, and not have navigated yet.
                    if (opener.IsCurrent) { args.NewWindow = popup.Browser; }
                    else { popup.Dispose(); }
                }
            }
            catch (Exception)
            {
                if (!quitting && popup != null && popup.IsCurrent)
                {
                    Log("Could not open a second WebView2 window.");
                    popup.InitializationFailed();
                }
            }
            finally
            {
                deferral.Complete();
            }
        }

        void CloseWindows(bool keepUnboundNewSession = false)
        {
            ClearSettingsHistory();
            Bridge.ResetConnection(keepUnboundNewSession);
            if (window != null)
            {
                PocketWindow closing = window;
                window = null;
                closing.SaveBounds();
                closing.Dispose();
            }

            foreach (PocketWindow popup in popups.ToArray())
            {
                popup.Dispose();
            }
        }

        internal int Badge { get { return badge; } }

        internal void SetBadge(int count)
        {
            if (quitting || count == badge)
            {
                return;
            }

            badge = count;
            UpdateTrayText();
            if (pageGeneration > 0) { Report("badge", new { generation = pageGeneration, count = count }); }

            if (window != null)
            {
                window.UpdateBadge();
            }

            foreach (PocketWindow popup in popups)
            {
                popup.UpdateBadge();
            }
        }

        void UpdateTrayText()
        {
            ApplyTrayIcon();
            string name = DictationMicOn ? "Pi Pocket (Microphone on)" :
                localPage && launcher == null ? "Pi Pocket (started by another launcher)" : "Pi Pocket";
            tray.Text = badge > 0 ? name + " (" + badge + " need you)" : name;
        }

        internal void BridgeTip(string body)
        {
            if (!quitting) { MessageBox.Show(body, "Pi Pocket", MessageBoxButtons.OK, MessageBoxIcon.Information); }
        }

        internal async void InvokeBridgeAction(string action)
        {
            if (quitting || !ready) { return; }
            switch (action)
            {
                case "new-session": Bridge.NewSession(); break;
                case "new-window": await NewSessionWindow(); break;
                case "server-settings": ShellAction("settings.open"); break;
            }
        }

        void LocalNotice(string body)
        {
            if (!quitting) { Bridge.Notices.Local(body); }
        }

        void OpenEdge()
        {
            if (FocusEdge())
            {
                return;
            }

            // The shell starts Edge with an address on its command line. Never give it a credential or a sign-in code.
            string target = pageAddress;
            string msedge = FindEdge();

            if (msedge != null)
            {
                string profile = Path.Combine(appDir, "Edge profile");
                ProcessStartInfo start = new ProcessStartInfo(msedge, Quote("--app=" + target) + " " +
                    Quote("--user-data-dir=" + profile) + " --no-first-run --no-default-browser-check");
                start.UseShellExecute = false;

                try
                {
                    Process started = Process.Start(start);

                    if (edge == null || edge.HasExited)
                    {
                        edge = started;
                        AddToJob(edge);
                    }

                    return;
                }
                catch (Exception error)
                {
                    Log("Could not start Edge (error " + error.HResult + ").");
                }
            }

            OpenInDefaultBrowser(target);
        }

        bool FocusEdge()
        {
            if (edge == null || edge.HasExited)
            {
                return false;
            }

            IntPtr found = IntPtr.Zero;
            int id = edge.Id;
            Native.EnumWindows(delegate (IntPtr window, IntPtr unused)
            {
                int owner;
                Native.GetWindowThreadProcessId(window, out owner);

                if (owner == id && Native.IsWindowVisible(window) && Native.GetWindow(window, 4) == IntPtr.Zero)
                {
                    found = window;

                    return false;
                }

                return true;
            }, IntPtr.Zero);

            if (found == IntPtr.Zero)
            {
                return false;
            }

            if (Native.IsIconic(found))
            {
                Native.ShowWindow(found, Native.SW_RESTORE);
            }

            Native.SetForegroundWindow(found);

            return true;
        }

        static string FindEdge()
        {
            string[] keys =
            {
                @"HKEY_CURRENT_USER\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe",
                @"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe",
                @"HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe",
            };

            foreach (string key in keys)
            {
                string path = Registry.GetValue(key, "", null) as string;

                if (!string.IsNullOrEmpty(path) && File.Exists(path.Trim('"')))
                {
                    return path.Trim('"');
                }
            }

            foreach (Environment.SpecialFolder folder in new[]
            {
                Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.ProgramFiles,
            })
            {
                string path = Path.Combine(Environment.GetFolderPath(folder), @"Microsoft\Edge\Application\msedge.exe");

                if (File.Exists(path))
                {
                    return path;
                }
            }

            return null;
        }

        internal void OpenInDefaultBrowser(string target)
        {
            Uri address;

            if (!Uri.TryCreate(target, UriKind.Absolute, out address) || address.UserInfo.Length != 0 ||
                (address.Scheme != Uri.UriSchemeHttp && address.Scheme != Uri.UriSchemeHttps && address.Scheme != Uri.UriSchemeMailto))
            {
                return;
            }

            try
            {
                Process.Start(new ProcessStartInfo(address.AbsoluteUri) { UseShellExecute = true });
            }
            catch (Exception)
            {
                Log("Could not open the default browser.");
            }
        }

        string OwnerToken(string data)
        {
            Dictionary<string, object> config = new JavaScriptSerializer()
                .Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(data, "config.json")));
            object token;

            if (!config.TryGetValue("ownerToken", out token) || !(token is string))
            {
                throw new InvalidDataException("config.json has no owner token");
            }

            return (string)token;
        }

/// Never through a proxy.
        static string Request(string method, string address, string token)
        {
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(address);
            request.Method = method;
            request.Proxy = null;
            request.Timeout = 10000;
            request.ReadWriteTimeout = 10000;
            request.AllowAutoRedirect = false;

            if (token != null)
            {
                request.Headers["Authorization"] = "Bearer " + token;
            }

            if (method != "GET")
            {
                request.Headers["X-Pocket"] = "1";
                request.ContentType = "application/json";
                byte[] body = Encoding.UTF8.GetBytes("{}");
                request.ContentLength = body.Length;

                using (Stream stream = request.GetRequestStream())
                {
                    stream.Write(body, 0, body.Length);
                }
            }

            using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
            using (StreamReader reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
            {
                char[] text = new char[16385];
                int size = reader.ReadBlock(text, 0, text.Length);
                if (size == text.Length) { throw new InvalidDataException("The local server response is too large."); }
                return new string(text, 0, size);
            }
        }

        static string Quote(string argument)
        {
            StringBuilder quoted = new StringBuilder("\"");
            int slashes = 0;

            foreach (char each in argument)
            {
                if (each == '\\')
                {
                    slashes++;

                    continue;
                }

                quoted.Append('\\', each == '"' ? slashes * 2 + 1 : slashes);
                slashes = 0;
                quoted.Append(each);
            }

            quoted.Append('\\', slashes * 2);

            return quoted.Append('"').ToString();
        }
    }
}
