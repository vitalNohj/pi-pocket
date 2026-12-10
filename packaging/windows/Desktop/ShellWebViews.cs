using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace PiPocket
{
    enum ShellWebProfile { Local, Remote, Settings }

    sealed partial class TrayApp
    {
        Task<CoreWebView2Environment> webEnvironment;
        string webDataFolder;
        string previewIdentityScript;
        ShellWebProfile SessionWebProfile { get { return localPage ? ShellWebProfile.Local : ShellWebProfile.Remote; } }
        internal bool PagePreview { get { return ShellWire.Text(ShellWire.Get(ShellWire.Get(snapshot, "home"), "active"), "kind") == "preview"; } }

        internal async Task<int?> PreviewIdentity(CoreWebView2 browser, string address, Func<bool> current)
        {
            if (previewIdentityScript == null)
            {
                try { previewIdentityScript = File.ReadAllText(Path.Combine(appDir, @"desktop-assets\controller\connection\preview-identity.js")); }
                catch (IOException) { previewIdentityScript = ""; }
                catch (UnauthorizedAccessException) { previewIdentityScript = ""; }
            }
            if (previewIdentityScript.Length == 0 || !current()) { return null; }

            // WebView2's ExecuteScriptAsync cannot await a fetch and runs in the page world.
            // Use the browser's top frame and a separate world, with no page message channel.
            var json = ShellWire.Serializer();
            var tree = json.DeserializeObject(await browser.CallDevToolsProtocolMethodAsync("Page.getFrameTree", "{}"));
            string frame = ShellWire.Text(ShellWire.Get(ShellWire.Get(tree, "frameTree"), "frame"), "id");
            if (frame == null || !current()) { return null; }

            var world = json.DeserializeObject(await browser.CallDevToolsProtocolMethodAsync("Page.createIsolatedWorld",
                json.Serialize(new { frameId = frame, worldName = "PiPocketPreview" })));
            int context = ShellWire.Number(world, "executionContextId");
            if (context == 0 || !current()) { return null; }

            // A service worker that the gateway's page installed could answer the page's fetch.
            // Send this page's requests to the network for the check. Only a preview window runs it,
            // and a promoted page opens in a new window.
            // C# 5 has no await in finally, so the bypass is turned off after the result or the error.
            await browser.CallDevToolsProtocolMethodAsync("Network.enable", "{}");
            object result = null;
            Exception failure = null;
            try
            {
                await browser.CallDevToolsProtocolMethodAsync("Network.setBypassServiceWorker", "{\"bypass\":true}");
                if (current())
                {
                    result = json.DeserializeObject(await browser.CallDevToolsProtocolMethodAsync("Runtime.evaluate", json.Serialize(new {
                        expression = "(async () => {\n" + previewIdentityScript + "\nreturn previewIdentity(" + json.Serialize(address) + "); })()",
                        contextId = context,
                        awaitPromise = true,
                        returnByValue = true,
                    })));
                }
            }
            catch (Exception error) { failure = error; }
            // Nothing else uses the Network domain of this browser.
            await browser.CallDevToolsProtocolMethodAsync("Network.setBypassServiceWorker", "{\"bypass\":false}");
            await browser.CallDevToolsProtocolMethodAsync("Network.disable", "{}");
            if (failure != null) { throw failure; }
            if (result == null) { return null; }
            object bridge = ShellWire.Get(ShellWire.Get(result, "result"), "value");
            return bridge is int && (int)bridge >= 0 && (int)bridge <= 1000 ? (int?)bridge : null;
        }

        async void OpenVerifiedPreview(PocketWindow previous)
        {
            bool shown = previous.Visible;
            bool focused = previous.IsForeground;
            PocketWindow made = MakePageWindow(pageAddress, Path.Combine(appDir, "window-bounds.txt"), previous.Profile);
            made.CopyWindowState(previous);
            // Keep the previous controller alive until the replacement is ready. Closing the
            // last controller first can lose the gateway's session-only cookie.
            if (made.TakeProfileFrom(previous)) { previous.Hide(); }
            if (focused) { made.ShowWindow(); }
            else if (shown) { made.ShowInBackground(); }
            else { GC.KeepAlive(made.Handle); }
            await LoadPage(made, pageAddress);
        }

        // All windows share one browser environment. Keep the local owner's old Default profile and give remote
        // servers their own cookie store. Settings only loads bundled assets and uses a separate private profile.
        internal async Task InitializeWebView(WebView2 view, ShellWebProfile profile)
        {
            string stage = "environment";
            try
            {
                Form form = view.FindForm();
                if (ui.InvokeRequired || Thread.CurrentThread.GetApartmentState() != ApartmentState.STA ||
                    form == null || !form.IsHandleCreated)
                {
                    throw new InvalidOperationException("The WebView2 control must have a window on the UI thread.");
                }

                GC.KeepAlive(view.Handle);
                if (webEnvironment == null || webEnvironment.IsFaulted || webEnvironment.IsCanceled)
                {
                    CoreWebView2Environment.GetAvailableBrowserVersionString(null);
                    WriteWebViewLog("Creating the WebView2 environment.");
                    webEnvironment = CoreWebView2Environment.CreateAsync(null, webDataFolder);
                }

                CoreWebView2Environment environment = await webEnvironment;
                if (view.IsDisposed) { return; }
                stage = "controller";
                WriteWebViewLog("Creating the " + profile + " WebView2 controller.");
                CoreWebView2ControllerOptions options = environment.CreateCoreWebView2ControllerOptions();
                if (profile != ShellWebProfile.Local) { options.ProfileName = profile.ToString(); }
                options.IsInPrivateModeEnabled = profile == ShellWebProfile.Settings;
                if (profile != ShellWebProfile.Settings)
                {
                    try { options.AllowHostInputProcessing = true; }
                    catch (NotImplementedException) { /* Older runtimes still have the menus. */ }
                }
                await view.EnsureCoreWebView2Async(environment, options);
                WriteWebViewLog("The " + profile + " WebView2 controller is ready. Runtime: " + environment.BrowserVersionString + ".");
            }
            catch (Exception error)
            {
                if (!quitting && !view.IsDisposed) { ReportWebViewFailure(profile, stage, error); }
                throw;
            }
        }

        internal void ReportWebViewFailure(ShellWebProfile profile, string stage, Exception error)
        {
            WriteWebViewLog(string.Format("WebView2 {0} {1} failed: 0x{2:X8}", profile, stage, error.HResult));
            if (profile == ShellWebProfile.Settings) { RecordView("failed", "settings"); }
        }

        internal void WriteWebViewLog(string message)
        {
            Log(message);
            try
            {
                Directory.CreateDirectory(stateFolder);
                string path = Path.Combine(stateFolder, "webview2.log");
                if (File.Exists(path) && new FileInfo(path).Length >= 64 * 1024) { File.Delete(path); }
                File.AppendAllText(path, DateTime.UtcNow.ToString("u") + " " + message + Environment.NewLine);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }
}
