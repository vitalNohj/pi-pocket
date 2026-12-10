using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Cache;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace PiPocket
{
    enum ShellWebProfile { Local, Remote, Settings }

    sealed class PreviewReply
    {
        public int? Bridge;
        public CookieCollection Cookies;
    }

    sealed partial class TrayApp
    {
        Task<CoreWebView2Environment> webEnvironment;
        string webDataFolder;
        ShellWebProfile SessionWebProfile { get { return localPage ? ShellWebProfile.Local : ShellWebProfile.Remote; } }
        internal bool PagePreview { get { return ShellWire.Text(ShellWire.Get(ShellWire.Get(snapshot, "home"), "active"), "kind") == "preview"; } }

        // The sign-in preview's identity check. A fetch from the page could get its answer from a service
        // worker that the gateway's page installed. So the app asks the network itself, outside the page,
        // with the preview's cookies for the address, the system's certificate checks, and no redirects.
        // The page and its requests stay as they are.
        internal async Task<int?> PreviewIdentity(CoreWebView2 browser, string address, Func<bool> current)
        {
            Uri endpoint = PreviewIdentityEndpoint(address);
            if (endpoint == null || !current()) { return null; }

            CoreWebView2CookieManager jar = browser.CookieManager;
            List<CoreWebView2Cookie> sent = await jar.GetCookiesAsync(endpoint.AbsoluteUri);
            if (!current()) { return null; }

            var cookies = new List<KeyValuePair<string, string>>();
            foreach (CoreWebView2Cookie cookie in sent) { cookies.Add(new KeyValuePair<string, string>(cookie.Name, cookie.Value)); }
            PreviewReply reply = await Task.Run(() => AskPreviewIdentity(endpoint, cookies));
            // A gateway can renew its session cookie in any reply. Give the preview the same cookies,
            // or the reopened page would send the old one.
            if (reply.Cookies != null) { KeepPreviewCookies(jar, sent, reply.Cookies); }
            return reply.Bridge;
        }

        static Uri PreviewIdentityEndpoint(string address)
        {
            Uri parsed;
            if (!Uri.TryCreate(address, UriKind.Absolute, out parsed) || (parsed.Scheme != "http" && parsed.Scheme != "https")) { return null; }
            // AbsolutePath and Query are already escaped. The Uri constructor does not escape them again.
            return new Uri(parsed.GetLeftPart(UriPartial.Authority) + parsed.AbsolutePath.TrimEnd('/') + "/api/pocket/info" + parsed.Query);
        }

        // Runs on a pool thread. Any failure only means no promotion.
        static PreviewReply AskPreviewIdentity(Uri endpoint, List<KeyValuePair<string, string>> cookies)
        {
            var reply = new PreviewReply();
            // This app has no target framework attribute, so .NET would start with old TLS versions. Let Windows choose.
            ServicePointManager.SecurityProtocol = SecurityProtocolType.SystemDefault;
            var request = (HttpWebRequest)WebRequest.Create(endpoint);
            request.Accept = "application/json";
            request.AllowAutoRedirect = false;
            request.Timeout = 4000;
            request.ReadWriteTimeout = 4000;
            request.CachePolicy = new RequestCachePolicy(RequestCacheLevel.NoCacheNoStore);
            request.CookieContainer = new CookieContainer();
            foreach (KeyValuePair<string, string> pair in cookies)
            {
                // The browser returned only the cookies that apply to the endpoint. A value that RFC 6265
                // does not allow cannot go in the container and is not sent.
                try { request.CookieContainer.Add(endpoint, new Cookie(pair.Key, pair.Value, "/")); }
                catch (CookieException) { }
            }

            HttpWebResponse response = null;
            try
            {
                try { response = (HttpWebResponse)request.GetResponse(); }
                catch (WebException error) { response = error.Response as HttpWebResponse; }
                if (response == null) { return reply; }
                reply.Cookies = response.Cookies;
                reply.Bridge = PreviewIdentityBridge(response, endpoint);
            }
            catch (Exception) { reply.Bridge = null; }
            finally { if (response != null) { response.Close(); } }
            return reply;
        }

        static int? PreviewIdentityBridge(HttpWebResponse response, Uri endpoint)
        {
            string type = (response.ContentType ?? "").Split(';')[0].Trim().ToLowerInvariant();
            if (response.StatusCode != HttpStatusCode.OK || response.ResponseUri.AbsoluteUri != endpoint.AbsoluteUri ||
                type != "application/json") { return null; }

            var body = new MemoryStream();
            using (Stream stream = response.GetResponseStream())
            {
                var buffer = new byte[4096];
                int read;
                while ((read = stream.Read(buffer, 0, buffer.Length)) > 0)
                {
                    body.Write(buffer, 0, read);
                    if (body.Length > 16 * 1024) { return null; }
                }
            }
            object identity = ShellWire.Serializer().DeserializeObject(new UTF8Encoding(false, true).GetString(body.ToArray()));
            if (ShellWire.Text(identity, "name") != "pi-pocket") { return null; }

            object bridge = ShellWire.Get(identity, "bridge");
            decimal value;
            if (bridge is int) { value = (int)bridge; }
            else if (bridge is decimal) { value = (decimal)bridge; }
            else { return null; }
            return value == decimal.Truncate(value) && value >= 0 && value <= 1000 ? (int?)(int)value : null;
        }

        // Keeps each existing cookie's SameSite, HttpOnly and Secure settings, and changes only its value and expiry.
        static void KeepPreviewCookies(CoreWebView2CookieManager jar, List<CoreWebView2Cookie> sent, CookieCollection renewed)
        {
            foreach (Cookie cookie in renewed)
            {
                CoreWebView2Cookie known = sent.Find(item => item.Name == cookie.Name && item.Path == cookie.Path);
                if (cookie.Expired)
                {
                    if (known != null) { jar.DeleteCookie(known); }
                    continue;
                }

                CoreWebView2Cookie next = known ?? jar.CreateCookie(cookie.Name, cookie.Value, cookie.Domain, cookie.Path);
                next.Value = cookie.Value;
                next.Expires = cookie.Expires; // DateTime.MinValue in both APIs: a session cookie.
                if (known == null)
                {
                    next.IsHttpOnly = cookie.HttpOnly;
                    next.IsSecure = cookie.Secure;
                }
                jar.AddOrUpdateCookie(next);
            }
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
