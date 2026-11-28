using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace PiPocket
{
    sealed partial class PocketWindow
    {
        bool CanAddPageContextItems()
        {
            return bridgeEnabled && committed && !IsDisposed && !Disposing && generation == host.PageGeneration &&
                Browser != null && IsServerAddress(Browser.Source, origin);
        }

        void AddPageContextMenu(CoreWebView2Environment environment)
        {
            CoreWebView2ContextMenuItem separator = null, settingsItem = null, windowOptions = null;
            Color? previousPanel = null, previousInk = null;
            Browser.ContextMenuRequested += delegate(object sender, CoreWebView2ContextMenuRequestedEventArgs args)
            {
                if (!args.ContextMenuTarget.IsRequestedForMainFrame || !CanAddPageContextItems()) { return; }

                // Keep WebView2's own rendering, keyboard access, editing and dictionary commands.
                // The public menu hook lets us theme only the new item's icon, not the engine's menu.
                Color? paper = SystemInformation.HighContrast ? null : panel;
                Color? ink = ThemeMark.Ink(paper, accent, text);
                if (settingsItem == null || paper != previousPanel || ink != previousInk)
                {
                    MemoryStream icon = null;
                    if (ink.HasValue)
                    {
                        // WebView2 rewinds the stream when it reads the icon. It owns the read lifetime.
                        icon = new MemoryStream();
                        using (var image = ThemeMark.Image(new Size(16, 16), paper.Value, ink.Value)) { image.Save(icon, ImageFormat.Png); }
                    }
                    settingsItem = ContextSettings(environment, "Desktop Settings…", null, icon);
                    previousPanel = paper;
                    previousInk = ink;
                }
                if (windowOptions == null)
                {
                    separator = environment.CreateContextMenuItem(string.Empty, null, CoreWebView2ContextMenuItemKind.Separator);
                    windowOptions = environment.CreateContextMenuItem("Window options", null, CoreWebView2ContextMenuItemKind.Submenu);
                    windowOptions.Children.Add(ContextSettings(environment, "Window Settings…", "window"));
                    windowOptions.Children.Add(ContextSettings(environment, "Appearance Settings…", "appearance"));
                }
                if (args.MenuItems.Count > 0) { args.MenuItems.Add(separator); }
                args.MenuItems.Add(settingsItem);
                args.MenuItems.Add(windowOptions);
            };
        }

        CoreWebView2ContextMenuItem ContextSettings(CoreWebView2Environment environment, string label, string section, Stream icon = null)
        {
            var item = environment.CreateContextMenuItem(label, icon, CoreWebView2ContextMenuItemKind.Command);
            item.CustomItemSelected += delegate { if (CanAddPageContextItems()) { host.OpenSettings(section); } };
            return item;
        }
    }
}
