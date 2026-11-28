using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;

namespace PiPocket
{
    sealed partial class TrayApp
    {
        internal void StartContextMenuTrace()
        {
            // Remote-only runs do not normally open the local launcher's log.
            if (System.Environment.GetEnvironmentVariable("PI_POCKET_TEST_CONTEXT_MENU") == "1") { OpenLog(); }
        }
    }

    sealed partial class PocketWindow
    {
        bool CanAddPageContextItems()
        {
            return bridgeEnabled && committed && !IsDisposed && !Disposing && generation == host.PageGeneration &&
                Browser != null && IsServerAddress(Browser.Source, origin);
        }

        void AddPageContextMenu(CoreWebView2Environment environment)
        {
            host.StartContextMenuTrace();
            Browser.ContextMenuRequested += delegate(object sender, CoreWebView2ContextMenuRequestedEventArgs args)
            {
                try
                {
                    var target = args.ContextMenuTarget;
                    var items = args.MenuItems;
                    bool canAdd = CanAddPageContextItems();
                    bool activeGeneration = generation == host.PageGeneration;
                    bool usableView = Browser != null && !IsDisposed && !Disposing;
                    string current = usableView ? Browser.Source : null;
                    bool sameOrigin = usableView && IsServerAddress(current, origin);
                    bool mainFrame = target.IsRequestedForMainFrame;
                    bool currentPage = string.Equals(target.PageUri, current, System.StringComparison.Ordinal);
                    bool currentFrame = string.Equals(target.FrameUri, current, System.StringComparison.Ordinal);
                    host.Log("WebView2 context menu: canAdd=" + canAdd + " bridgeEnabled=" + bridgeEnabled +
                        " committed=" + committed + " activeGeneration=" + activeGeneration + " usableView=" + usableView +
                        " sameOrigin=" + sameOrigin + " mainFrame=" + mainFrame + " currentPage=" + currentPage +
                        " currentFrame=" + currentFrame + " kind=" + target.Kind + " editable=" + target.IsEditable +
                        " count=" + items.Count);
                    // Some runtimes report that a top-level right-click was in a subframe.
                    // For that case, require the target frame's exact URL, not just the server origin.
                    if (!canAdd || !currentPage || (!mainFrame && !currentFrame)) { return; }

                    // Keep the engine's editing and spelling commands in their original order.
                    var settingsItem = ContextSettings(environment, "Desktop Settings…", null);
                    var windowOptions = environment.CreateContextMenuItem("Window options", null, CoreWebView2ContextMenuItemKind.Submenu);
                    windowOptions.Children.Insert(0, ContextSettings(environment, "Window Settings…", "window"));
                    windowOptions.Children.Insert(1, ContextSettings(environment, "Appearance Settings…", "appearance"));
                    bool hasNativeItems = items.Count > 0;
                    items.Insert(0, settingsItem);
                    items.Insert(1, windowOptions);
                    if (hasNativeItems)
                    {
                        var separator = environment.CreateContextMenuItem("Pi Pocket", null, CoreWebView2ContextMenuItemKind.Separator);
                        items.Insert(2, separator);
                    }
                }
                catch (COMException error)
                {
                    // An older runtime can still show its own menu if it rejects an app item.
                    host.Log("Could not extend the WebView2 context menu: 0x" + error.ErrorCode.ToString("X8"));
                }
            };
            host.Log("WebView2 context menu: listener registered; runtime=" + environment.BrowserVersionString);
        }

        CoreWebView2ContextMenuItem ContextSettings(CoreWebView2Environment environment, string label, string section)
        {
            var item = environment.CreateContextMenuItem(label, null, CoreWebView2ContextMenuItemKind.Command);
            item.CustomItemSelected += delegate
            {
                host.OnUi(delegate { if (CanAddPageContextItems()) { host.OpenSettings(section); } });
            };
            return item;
        }
    }
}
