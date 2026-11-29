using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Media;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace PiPocket
{
    sealed partial class TrayApp
    {
        DictationAnywhere anywhere;
        object SpeechPrefs { get { return ShellWire.Get(ShellWire.Get(snapshot, "preferences"), "dictation"); } }
        object SpeechState { get { return ShellWire.Get(snapshot, "dictation"); } }
        bool AnywhereEnabled { get { return ShellWire.Flag(SpeechPrefs, "anywhere"); } }
        bool DictationMicOn { get { return anywhere != null && anywhere.Recording; } }

        sealed class DictationAnywhere : IDisposable
        {
            readonly TrayApp owner;
            readonly DictationPill pill = new DictationPill();
            readonly System.Windows.Forms.Timer hide = new System.Windows.Forms.Timer { Interval = 2400 };
            Session active;
            DictationTarget menuTarget;
            DateTime menuAt;
            string permissionKey, permissionMic;
            bool enabled, disposed;

            sealed class Session
            {
                public readonly string Id = Guid.NewGuid().ToString("N");
                public readonly CancellationTokenSource End = new CancellationTokenSource();
                public readonly uint ClipboardVersion = DictationTarget.ClipboardVersion;
                public DictationTarget Target;
                public Task Capture;
                public bool Stopping, Sound, MicOn;
                public volatile bool Discard;
            }

            public DictationAnywhere(TrayApp owner)
            {
                this.owner = owner;
                hide.Tick += delegate { hide.Stop(); pill.Hide(); pill.Words(""); };
                owner.tray.MouseDown += MouseDown;
            }

            public bool Active { get { return active != null; } }
            public bool AllowFixtureKeys { get { return FixturePcm != null; } }
            public bool Recording { get { return active != null && active.MicOn; } }

            public void Apply(bool requested)
            {
                if (enabled == requested) { return; }
                enabled = requested;
                if (!enabled) { Cancel(); menuTarget = null; }
                Permissions(enabled && FixtureBlocked ? "blocked" : "unknown");
            }

            void Permissions(string microphone)
            {
                string keys = owner.dictationKey != null && owner.dictationKey.Installed ? "ready" : "unavailable";
                if (keys == permissionKey && microphone == permissionMic && enabled) { return; }
                permissionKey = keys;
                permissionMic = microphone;
                owner.Report("dictation.anywhere.permissions", new { key = keys, microphone = microphone });
            }

            void MouseDown(object sender, MouseEventArgs args)
            {
                if (!enabled || args.Button != MouseButtons.Right) { return; }
                menuTarget = DictationTarget.Capture();
                menuAt = DateTime.UtcNow;
            }

            public void Key(string op, bool fromMenu = false)
            {
                if (op == "cancel") { Cancel(); return; }
                if (!enabled) { return; }
                if (active != null)
                {
                    if (op == "toggle" || op == "release") { Stop(active); }
                    return;
                }
                if (op != "toggle" && op != "hold") { return; }
                DictationTarget target = fromMenu && DateTime.UtcNow - menuAt < TimeSpan.FromSeconds(60)
                    ? menuTarget : DictationTarget.Capture();
                menuTarget = null;
                Start(target);
            }

            Task<object> Report(string op, Session session, byte[] frame = null)
            {
                return owner.DictationReport("anywhere." + op, frame == null ? (object)new { id = session.Id }
                    : new { id = session.Id, pcm = Convert.ToBase64String(frame) });
            }

            async void Start(DictationTarget target)
            {
                if (!ShellWire.Flag(owner.SpeechState, "anywhereReady"))
                {
                    Note("Select a speech model and finish any other recording first.");
                    return;
                }
                if (FixtureBlocked)
                {
                    Permissions("blocked");
                    Note(MicrophoneProblem);
                    return;
                }

                var next = new Session { Target = target, Sound = !false.Equals(ShellWire.Get(owner.SpeechPrefs, "sound")) };
                active = next;
                hide.Stop();
                pill.Status("Starting offline dictation…");
                pill.Words("");
                pill.Meter(0);
                pill.Place();
                pill.Show();
                bool warmed = false;
                try
                {
                    await Report("start", next);
                    if (active != next) { return; }
                    warmed = true;
                    if (next.Stopping) { Stop(next, true); return; }
                    next.MicOn = true;
                    pill.Status("●  Listening — offline dictation");
                    owner.UpdateTrayText();
                    Tone(next, true);
                    var level = new Progress<int>(value =>
                    {
                        if (active == next && next.MicOn)
                        {
                            Permissions("ready");
                            pill.Meter(value);
                        }
                    });
                    next.Capture = DictationCapture.Run(FixturePcm, frame =>
                    {
                        // Normal Stop cancels the input device, not the buffered tail it flushes.
                        if (next.Discard) { return; }
                        int peak = 0;
                        for (int i = 0; i < frame.Length; i += 2)
                        {
                            peak = Math.Max(peak, Math.Abs((int)(short)(frame[i] | frame[i + 1] << 8)));
                        }
                        ((IProgress<int>)level).Report(Math.Min(100, peak * 300 / 32768));
                        Task<object> write = Report("frame", next, frame);
                        if (!((Task)write).Wait(2500)) { throw new IOException("The speech pipe did not answer."); }
                    }, next.End.Token);
                    await next.Capture;
                    if (active == next && !next.Stopping) { Stop(next); }
                }
                catch (Exception error)
                {
                    if (active == next)
                    {
                        if (warmed) { Permissions(error.GetBaseException().HResult == unchecked((int)0x80070005) ? "blocked" : "unknown"); }
                        Fail(warmed ? MicrophoneProblem : error is InvalidOperationException ? error.Message : "The speech model did not start.");
                    }
                }
            }

            async void Stop(Session session, bool warmed = false)
            {
                if (session.Stopping && !warmed) { return; }
                session.Stopping = true;
                if (session.Capture == null && !warmed) { return; }
                EndMic(session);
                pill.Status("Finishing offline dictation…");
                pill.Meter(0);
                try
                {
                    if (session.Capture != null) { await session.Capture; }
                    if (active == session) { await Report("stop", session); }
                }
                catch (Exception) { if (active == session) { Fail("Offline dictation could not finish."); } }
            }

            public void Event(object data)
            {
                var session = active;
                if (session == null || !enabled || session.Id != ShellWire.Text(data, "id")) { return; }
                string type = ShellWire.Text(data, "type");
                if (type == "result")
                {
                    pill.Words(String.Join(" ", ShellWire.Items(ShellWire.Get(data, "parts")).Select(part => ShellWire.Text(part, "text"))));
                }
                else if (type == "stop") { Stop(session); }
                else if (type == "error") { Fail(ShellWire.Text(data, "message") ?? "Offline dictation stopped."); }
                else if (type == "empty") { Finish(); Note("No speech heard."); }
                else if (type == "end")
                {
                    string text = ShellWire.Text(data, "text");
                    Finish();
                    if (String.IsNullOrWhiteSpace(text) || text.Length > 6000 || text.IndexOf('\0') >= 0) { return; }
                    if (ShellWire.Text(owner.SpeechPrefs, "destination") != "copy" && session.Target != null && session.Target.Insert(text)) { return; }
                    Note(DictationTarget.Copy(text, pill.Handle, session.ClipboardVersion)
                        ? "Dictation copied. Paste it where you want it."
                        : "Clipboard unchanged. Use Copy Last Dictation in the tray.");
                }
            }

            public void Copy(string text)
            {
                if (!DictationTarget.Copy(text, pill.Handle, null)) { throw new InvalidOperationException("Could not copy the dictation. Try again."); }
            }

            public void OpenSettings()
            {
                if (enabled) { Process.Start(new ProcessStartInfo("ms-settings:privacy-microphone") { UseShellExecute = true }); }
            }

            const string MicrophoneProblem = "Microphone unavailable. Check Windows microphone privacy settings and the selected device.";

            void EndMic(Session session)
            {
                session.End.Cancel();
                if (session.MicOn)
                {
                    session.MicOn = false;
                    owner.UpdateTrayText();
                    Tone(session, false);
                }
            }

            static void Tone(Session session, bool start)
            {
                if (session.Sound)
                {
                    try { if (start) { SystemSounds.Asterisk.Play(); } else { SystemSounds.Beep.Play(); } }
                    catch (InvalidOperationException) { } // A system sound may not be available.
                }
            }

            void Note(string message)
            {
                if (disposed) { return; }
                pill.Status(message);
                pill.Words("");
                pill.Meter(0);
                if (!pill.Visible) { pill.Place(); pill.Show(); }
                hide.Stop();
                hide.Start();
            }

            void Fail(string message) { Cancel(failed: true); Note(message); }

            void Finish()
            {
                var session = active;
                active = null;
                if (session != null)
                {
                    session.Discard = true;
                    EndMic(session);
                    if (session.Capture == null || session.Capture.IsCompleted) { session.End.Dispose(); }
                    else { session.Capture.ContinueWith(_ => session.End.Dispose(), TaskScheduler.Default); }
                }
                hide.Stop();
                pill.Hide();
                pill.Words("");
            }

            public void Cancel(bool failed = false)
            {
                var session = active;
                Finish();
                if (session != null)
                {
                    owner.Report(failed ? "dictation.anywhere.fail" : "dictation.anywhere.cancel", new { id = session.Id });
                }
            }

            public void Dispose()
            {
                disposed = true;
                Cancel();
                owner.tray.MouseDown -= MouseDown;
                hide.Dispose();
                pill.Dispose();
            }

            static string FixturePcm
            {
                get
                {
#if DESKTOP_RECOVERY_SMOKE
                    if (!String.IsNullOrEmpty(Environment.GetEnvironmentVariable("PI_POCKET_DESKTOP_STATE")))
                    {
                        return Environment.GetEnvironmentVariable("PI_POCKET_DICTATION_ANYWHERE_PCM");
                    }
#endif
                    return null;
                }
            }

            static bool FixtureBlocked
            {
                get { return FixturePcm != null && Environment.GetEnvironmentVariable("PI_POCKET_DICTATION_ANYWHERE_MIC") == "blocked"; }
            }
        }
    }
}
