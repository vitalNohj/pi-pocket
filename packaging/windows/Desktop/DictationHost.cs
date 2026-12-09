using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace PiPocket
{
    sealed partial class TrayApp
    {
        DictationKey dictationKey;
        PocketWindow lastDictationView;
        readonly HashSet<string> speechConsent = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        internal string DictationScript { get { return Path.Combine(appDir, @"desktop-assets\protocol\page-dictation.js"); } }

        void ShowSpeechModelFolder()
        {
            string folder = Path.Combine(stateFolder, "speech-models-v1");
            if (!Directory.Exists(folder) || (File.GetAttributes(folder) & FileAttributes.ReparsePoint) != 0)
            {
                throw new InvalidOperationException("The model folder is not available.");
            }
            using (Process.Start(new ProcessStartInfo(folder) { UseShellExecute = true, Verb = "open" })) { }
        }

        void StartDictationKey()
        {
            anywhere = new DictationAnywhere(this);
            dictationKey = new DictationKey(DictationKeyTarget, () =>
                new[] { ShellWire.Text(SpeechPrefs, "key"), ShellWire.Text(SpeechPrefs, "keyMode") },
                (target, op) =>
                {
                    var page = target as PocketWindow;
                    string scope = page == null ? null : page.DictationKeyScope;
                    IntPtr original = DictationTarget.Foreground;
                    OnUi(delegate
                    {
                        if (quitting || ((op == "toggle" || op == "hold") && DictationTarget.Foreground != original)) { return; }
                        if (anywhere != null && (anywhere.Active || ReferenceEquals(target, anywhere)))
                        {
                            anywhere.Key(op == "escape" || op == "interrupt" ? "cancel" : op);
                        }
                        else if (page != null && page.DictationKeyScope == scope) { page.SendDictationKey(op); }
                    });
                }, () => anywhere != null && anywhere.AllowFixtureKeys);
        }

        object DictationKeyTarget()
        {
            Form active = Form.ActiveForm;
            var settings = active as ShellSettings;
            if (settings != null && settings.LearningDictationKey) { return null; }
            var page = active as PocketWindow;
            if (page != null && page.HasDictation && page.Handle == DictationTarget.Foreground) { return page; }
            return AnywhereEnabled ? anywhere : null;
        }

        internal bool CanDictateAnywhere { get { return AnywhereEnabled && anywhere != null; } }
        internal void UnhandledDictationKey(string op) { if (CanDictateAnywhere) { anywhere.Key(op); } }
        void CancelAnywhere() { if (anywhere != null) { anywhere.Cancel(); } }

        void ApplyDictationPreferences()
        {
            if (anywhere != null) { anywhere.Apply(AnywhereEnabled); }
        }

        object AnywhereOperation(string op, object data)
        {
            if (anywhere == null) { return null; }
            if (op == "event") { anywhere.Event(data); }
            else if (op == "copy") { anywhere.Copy(RecentDictationText(data, true)); }
            else if (op == "cancel") { anywhere.Cancel(); }
            else if (op == "systemSettings") { anywhere.OpenSettings(); }
            return null;
        }

        internal void RememberDictationView(PocketWindow page) { lastDictationView = page; }

        internal string DictationFixture(string origin)
        {
            // The integration test uses an isolated local app profile and substitutes only the PCM source.
            return !String.IsNullOrEmpty(Environment.GetEnvironmentVariable("PI_POCKET_DESKTOP_STATE")) && new Uri(origin).IsLoopback
                ? Environment.GetEnvironmentVariable("PI_POCKET_DICTATION_SMOKE_PCM") : null;
        }

        internal bool AllowDictation(PocketWindow view, string origin)
        {
            if (DictationFixture(origin) != null || speechConsent.Contains(origin)) { return true; }
            if (MessageBox.Show(view, "Allow the microphone for offline dictation on this server?\n\n" + origin +
                "\n\nPi Pocket recognizes speech on this device. It does not send audio to the server.",
                "Pi Pocket Dictation", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes)
            {
                return false;
            }
            speechConsent.Add(origin);
            return true;
        }

        internal Task<object> DictationReport(string op, object data)
        {
            if (controller == null || quitting) { throw new InvalidOperationException("The desktop controller is not available."); }
            return controller.Call("host.report", new { @event = "dictation." + op, data = data });
        }

        async Task<object> DictationOperation(string op, object data)
        {
            if (op == "toggle")
            {
                if (CanDictateAnywhere)
                {
                    var focused = DictationKeyTarget() as PocketWindow;
                    if (anywhere.Active || focused == null || !focused.SendDictationKey("toggle")) { anywhere.Key("toggle", fromMenu: true); }
                    return null;
                }
                PocketWindow target = Form.ActiveForm as PocketWindow ?? lastDictationView ?? window;
                if (target == null || target.IsDisposed || !target.Visible || !target.HasDictation)
                {
                    throw new InvalidOperationException("Focus an editable Pi Pocket composer first.");
                }
                target.ShowWindow();
                if (!target.SendDictationKey("toggle")) { throw new InvalidOperationException("Focus an editable Pi Pocket composer first."); }
            }
            else if (op == "copy")
            {
                Clipboard.SetText(RecentDictationText(data, false), TextDataFormat.UnicodeText);
            }
            else
            {
                PocketWindow target = FindDictationView(data);
                if (target != null) { await target.DictationResult(data); }
            }
            return null;
        }

        string RecentDictationText(object data, bool fromAnywhere)
        {
            // Copy belongs to the active connection, whether or not a Pocket window is open.
            object active = ShellWire.Get(ShellWire.Get(snapshot, "home"), "active");
            object generation = ShellWire.Get(data, "generation");
            string text = ShellWire.Text(data, "text");
            if (!(generation is int) || (int)generation != ShellWire.Number(active, "generation") ||
                (fromAnywhere ? !AnywhereEnabled : (int)generation <= 0) || String.IsNullOrEmpty(text) || text.Length > 6000)
            {
                throw new InvalidOperationException("There is no recent dictation to copy.");
            }
            return text;
        }

        PocketWindow FindDictationView(object data)
        {
            if (window != null && window.HasDictationScope(data)) { return window; }
            foreach (PocketWindow extra in popups)
            {
                if (extra.HasDictationScope(data)) { return extra; }
            }
            return null;
        }

        internal void ShowDictationFixtureMenu(PocketWindow owner)
        {
            trayMenu.Show(owner, owner.PointToClient(Cursor.Position));
        }

        void StopDictation()
        {
            if (dictationKey != null) { dictationKey.Dispose(); dictationKey = null; }
            if (anywhere != null) { anywhere.Dispose(); anywhere = null; }
            if (window != null) { window.DetachDictation(); }
            foreach (PocketWindow extra in popups.ToArray()) { extra.DetachDictation(); }
            lastDictationView = null;
            speechConsent.Clear();
        }
    }

    sealed partial class PocketWindow
    {
        string dictationScope;
        DictationSession speech;
        Label dictationIndicator;
        bool askingForMic;
        string pendingDictationKey, pendingDictationOp;
        DateTime pendingDictationUntil;

        bool DictationOrigin { get { return new Uri(origin).Scheme == "https" || new Uri(origin).IsLoopback; } }
        bool DictationPage
        {
            get { return DictationOrigin && bridge != null && bridge.Lease != null && committed && !IsDisposed && !Disposing && generation == host.PageGeneration &&
                Browser != null && IsServerAddress(Browser.Source, origin); }
        }
        bool DictationFocus { get { return DictationPage && ShownToUser && Form.ActiveForm == this; } }
        internal bool HasDictation { get { return DictationPage && dictationScope != null; } }

        sealed class DictationSession
        {
            public string Scope, Id;
            public CancellationTokenSource End = new CancellationTokenSource();
            public Task Capture;
            public bool Stopping;
            public volatile bool Discard;
        }

        internal bool HasDictationScope(object data)
        {
            return HasDictation && generation == ShellWire.Number(data, "generation") && dictationScope == ShellWire.Text(data, "scope");
        }

        string InstallDictation()
        {
            if (!DictationOrigin || !File.Exists(host.DictationScript)) { return "null"; }
            Deactivate += delegate { if (!askingForMic) { CancelDictation(); } };
            Activated += delegate { if (HasDictation) { host.RememberDictationView(this); } };
            VisibleChanged += delegate { if (!ShownToUser) { CancelDictation(); } };
            Resize += delegate { if (!ShownToUser) { CancelDictation(); } };
            Disposed += delegate { DetachDictation(); };
            return File.ReadAllText(host.DictationScript).Trim().TrimEnd(';');
        }

        static bool SpeechId(string value)
        {
            if (value == null || value.Length != 32) { return false; }
            foreach (char item in value)
            {
                if (!(item >= '0' && item <= '9') && !(item >= 'a' && item <= 'f')) { return false; }
            }
            return true;
        }

        Task<object> ReportSpeech(string op, string scope, string id = null, byte[] frame = null)
        {
            var data = new Dictionary<string, object> { { "generation", generation }, { "scope", scope } };
            if (id != null) { data["id"] = id; }
            if (frame != null) { data["pcm"] = Convert.ToBase64String(frame); }
            return host.DictationReport(op, data);
        }

        async void ReceiveDictation(object message)
        {
            if (!DictationPage) { return; }
            string op = ShellWire.Text(message, "op");
            string scope = ShellWire.Text(message, "scope");
            string id = ShellWire.Text(message, "id");

            try
            {
                if (op == "settings" && DictationFocus) { host.OpenSettings("dictation"); return; }
                if (!SpeechId(scope)) { return; }
                if (op == "attach" && dictationScope != scope)
                {
                    DetachDictation();
                    dictationScope = scope;
                    if (DictationFocus) { host.RememberDictationView(this); }
                    await ReportSpeech("attach", scope);
                }
                else if (scope == dictationScope)
                {
                    if (op == "detach") { DetachDictation(); }
                    else if (op == "key-unhandled" && pendingDictationKey != null && id == pendingDictationKey)
                    {
                        pendingDictationKey = null;
                        if (speech == null && DictationFocus && DateTime.UtcNow <= pendingDictationUntil)
                        {
                            host.UnhandledDictationKey(pendingDictationOp);
                        }
                    }
                    else if (op == "start" && SpeechId(id) && speech == null)
                    {
                        pendingDictationKey = null;
                        await StartDictation(scope, id);
                    }
                    else if (speech != null && speech.Id == id)
                    {
                        if (op == "stop") { await FinishDictation(speech); }
                        else if (op == "cancel") { CancelDictation(false); }
                    }
                }
            }
            catch (Exception) { CancelDictation(); }
        }

        async Task StartDictation(string scope, string id)
        {
            if (!DictationFocus)
            {
                SendSpeech("error", scope, id, message: "Focus an editable Pi Pocket composer first.");
                return;
            }
            var session = new DictationSession { Scope = scope, Id = id };
            speech = session;

            try
            {
                askingForMic = true;
                bool consent;
                try { consent = host.AllowDictation(this, origin); }
                finally { askingForMic = false; }
                if (speech != session || !DictationFocus) { CancelDictation(); return; }
                if (!consent) { throw new InvalidOperationException("Microphone access was not allowed for this server."); }
                await ReportSpeech("start", scope, id);
                if (speech != session) { return; }
                if (!DictationFocus) { CancelDictation(); return; }
                if (session.Stopping) { await FinishDictation(session, true); return; }

                ShowDictationIndicator(true);
                session.Capture = DictationCapture.Run(host.DictationFixture(origin), frame =>
                {
                    if (session.Discard) { return; }
                    Task<object> write = ReportSpeech("frame", scope, id, frame);
                    if (!((Task)write).Wait(2500)) { throw new IOException("The speech pipe did not answer."); }
                }, session.End.Token);
                await session.Capture;
                if (speech == session && !session.Stopping) { await FinishDictation(session); }
            }
            catch (Exception error)
            {
                if (speech == session)
                {
                    string problem = error is InvalidOperationException ? error.Message :
                        "Could not use the microphone. Check Windows microphone privacy settings and the selected device.";
                    SendSpeech("error", scope, id, message: problem);
                    CancelDictation(notify: false, failed: true);
                }
            }
            finally { session.End.Dispose(); }
        }

        async Task FinishDictation(DictationSession session, bool warmed = false)
        {
            if (session.Stopping && !warmed) { return; }
            session.Stopping = true;
            if (session.Capture == null && !warmed) { return; } // Finish when the model is ready.
            session.End.Cancel();
            ShowDictationIndicator(false);
            if (session.Capture != null) { await session.Capture; }
            if (speech != session) { return; }
            await ReportSpeech("stop", session.Scope, session.Id);
        }

        void ShowDictationIndicator(bool show)
        {
            if (IsDisposed || Disposing) { return; }
            if (show && dictationIndicator == null)
            {
                dictationIndicator = new Label { Text = "●  Microphone on — offline dictation", Dock = DockStyle.Top,
                    Height = 27, TabStop = false, TextAlign = ContentAlignment.MiddleCenter, BackColor = Color.DarkRed, ForeColor = Color.White };
                Controls.Add(dictationIndicator);
            }
            if (dictationIndicator != null) { dictationIndicator.Visible = show; dictationIndicator.BringToFront(); }
        }

        internal void CancelDictation(bool notify = true, bool failed = false)
        {
            pendingDictationKey = null;
            var session = speech;
            if (session == null) { return; }
            speech = null;
            session.Discard = true;
            try { session.End.Cancel(); }
            catch (ObjectDisposedException) { }
            ShowDictationIndicator(false);
            host.Report(failed ? "dictation.fail" : "dictation.cancel", new { generation = generation, scope = session.Scope, id = session.Id });
            if (notify) { SendSpeech("cancel", session.Scope, session.Id); }
        }

        internal void DetachDictation()
        {
            CancelDictation();
            if (dictationScope != null)
            {
                host.Report("dictation.detach", new { generation = generation, scope = dictationScope });
                dictationScope = null;
            }
        }

        bool SendSpeech(string op, string scope, string id = null, object parts = null, string message = null)
        {
            if (!DictationPage || scope == null) { return false; }
            return bridge.SendDictation(op, scope, id, parts, message);
        }

        const int DictationFixtureMenuMessage = 0x8031; // WM_APP + 49, used by the installer driver.

        bool ShowDictationFixtureMenu()
        {
            // Only a focused loopback view with the isolated PCM fixture can open this menu by message.
            if (host == null || !HasDictation || !DictationFocus || host.DictationFixture(origin) == null) { return false; }
            BeginInvoke((MethodInvoker)delegate { host.ShowDictationFixtureMenu(this); });
            return true;
        }

        internal bool SendDictationKey(string op)
        {
            pendingDictationKey = null;
            if (!DictationFocus || !HasDictation) { return false; }
            if (host.CanDictateAnywhere && speech == null && (op == "toggle" || op == "hold"))
            {
                pendingDictationKey = Guid.NewGuid().ToString("N");
                pendingDictationOp = op;
                pendingDictationUntil = DateTime.UtcNow.AddSeconds(1);
            }
            return SendSpeech(op, dictationScope, pendingDictationKey);
        }

        internal async Task DictationResult(object data)
        {
            var session = speech;
            if (session == null || !HasDictationScope(data) || session.Id != ShellWire.Text(data, "id")) { return; }
            string op = ShellWire.Text(data, "type");
            if (op == "stop") { await FinishDictation(session); return; }
            if (!DictationFocus) { CancelDictation(); return; }
            SendSpeech(op, session.Scope, session.Id, ShellWire.Get(data, "parts"), ShellWire.Text(data, "message"));
            if (op == "end" || op == "empty" || op == "error") { CancelDictation(false); }
        }
    }
}
