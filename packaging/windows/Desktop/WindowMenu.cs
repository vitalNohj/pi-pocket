using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace PiPocket
{
    sealed partial class PocketWindow
    {
        void SeedWindowPalette()
        {
            if (!bridgeEnabled || generation != host.PageGeneration) { return; }
            var palette = host.SavedWindowTheme;
            desk = ReadColor(ShellWire.Text(palette, "background"));
            panel = ReadColor(ShellWire.Text(palette, "panel"));
            text = ReadColor(ShellWire.Text(palette, "text"));
            accent = ReadColor(ShellWire.Text(palette, "accent"));
            dark = ShellWire.Flag(palette, "dark");
        }
    }

    sealed partial class TrayApp
    {
        Icon themedTrayIcon;
        Color? trayPanel, trayInk;
        bool trayBadged;

        internal object SavedWindowTheme { get { return ShellWire.Get(ShellWire.Get(snapshot, "window"), "theme"); } }

        internal void ReportWindowTheme(PocketWindow source, object palette)
        {
            if (source == window) { Report("window.theme", new { generation = pageGeneration, palette = palette }); }
        }

        void ApplyTrayAppearance()
        {
            if (windowPrefs.trayStyle == "pocket" && !SystemInformation.HighContrast)
            {
                Color? panel = PocketWindow.ReadColor(ShellWire.Text(SavedWindowTheme, "panel"));
                Color? text = PocketWindow.ReadColor(ShellWire.Text(SavedWindowTheme, "text"));
                if (panel.HasValue && text.HasValue)
                {
                    var colors = new TrayColors(panel.Value, text.Value);
                    if (ThemeMark.Readable(text.Value, panel.Value) && ThemeMark.Readable(text.Value, colors.MenuItemSelected))
                    {
                        trayMenu.Renderer = new TrayRenderer(colors, text.Value);
                        trayMenu.ForeColor = text.Value;
                        return;
                    }
                }
            }
            trayMenu.RenderMode = ToolStripRenderMode.System;
            trayMenu.ForeColor = SystemColors.MenuText;
        }

        void ApplyTrayIcon()
        {
            if (quitting) { return; }
            object palette = SystemInformation.HighContrast ? null : SavedWindowTheme;
            Color? panel = PocketWindow.ReadColor(ShellWire.Text(palette, "panel"));
            Color? ink = ThemeMark.Ink(panel, PocketWindow.ReadColor(ShellWire.Text(palette, "accent")),
                PocketWindow.ReadColor(ShellWire.Text(palette, "text")));
            if (DictationMicOn)
            {
                panel = Color.White;
                ink = Color.Firebrick;
            }
            bool badged = badge > 0;
            if (panel == trayPanel && ink == trayInk && badged == trayBadged) { return; }

            trayPanel = panel;
            trayInk = ink;
            trayBadged = badged;
            Icon old = themedTrayIcon;
            themedTrayIcon = null;
            if (panel.HasValue && ink.HasValue)
            {
                var icon = ThemeMark.Icon(baseIcon.Size, panel.Value, ink.Value);
                if (badged)
                {
                    using (icon) { themedTrayIcon = TaskbarBadge.TrayDot(icon); }
                }
                else { themedTrayIcon = icon; }
            }
            if (badged && themedTrayIcon == null && dottedIcon == null) { dottedIcon = TaskbarBadge.TrayDot(baseIcon); }
            tray.Icon = themedTrayIcon ?? (badged ? dottedIcon : baseIcon);
            if (old != null) { old.Dispose(); }
        }
    }

    sealed class TrayRenderer : ToolStripProfessionalRenderer
    {
        readonly Color text;

        internal TrayRenderer(TrayColors colors, Color text) : base(colors) { this.text = text; }

        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs args)
        {
            // The system disabled-text gray can disappear on a server-supplied panel color.
            args.TextColor = args.Item.Enabled ? text : ((TrayColors)ColorTable).DisabledText;
            base.OnRenderItemText(args);
        }
    }

    sealed class TrayColors : ProfessionalColorTable
    {
        readonly Color panel, selection;
        public Color DisabledText { get; private set; }

        internal TrayColors(Color panel, Color text)
        {
            this.panel = panel;
            selection = Blend(panel, text, 1, 8);
            Color muted = Blend(text, panel, 1, 3);
            DisabledText = ThemeMark.Readable(muted, panel) ? muted : text;
            UseSystemColors = false;
        }

        static Color Blend(Color first, Color second, int amount, int total)
        {
            int rest = total - amount;
            return Color.FromArgb((first.R * rest + second.R * amount) / total,
                (first.G * rest + second.G * amount) / total, (first.B * rest + second.B * amount) / total);
        }

        public override Color ToolStripDropDownBackground { get { return panel; } }
        public override Color ImageMarginGradientBegin { get { return panel; } }
        public override Color ImageMarginGradientMiddle { get { return panel; } }
        public override Color ImageMarginGradientEnd { get { return panel; } }
        public override Color MenuItemSelected { get { return selection; } }
        public override Color MenuItemBorder { get { return selection; } }
        public override Color MenuBorder { get { return selection; } }
        public override Color SeparatorDark { get { return selection; } }
        public override Color SeparatorLight { get { return panel; } }
    }

    static class ThemeMark
    {
        [DllImport("user32.dll")]
        static extern bool DestroyIcon(IntPtr icon);

        internal static bool Readable(Color ink, Color surface)
        {
            double a = Luminance(ink), b = Luminance(surface);
            return (Math.Max(a, b) + 0.05) / (Math.Min(a, b) + 0.05) >= 4.5;
        }

        static double Luminance(Color color)
        {
            return 0.2126 * Linear(color.R) + 0.7152 * Linear(color.G) + 0.0722 * Linear(color.B);
        }

        static double Linear(byte channel)
        {
            double value = channel / 255.0;
            return value <= 0.04045 ? value / 12.92 : Math.Pow((value + 0.055) / 1.055, 2.4);
        }

        internal static Color? Ink(Color? panel, Color? accent, Color? text)
        {
            if (!panel.HasValue) { return null; }
            if (accent.HasValue && Readable(accent.Value, panel.Value)) { return accent; }
            return text.HasValue && Readable(text.Value, panel.Value) ? text : null;
        }

        internal static Bitmap Image(Size size, Color panel, Color ink)
        {
            var image = new Bitmap(size.Width, size.Height);
            using (Graphics graphics = Graphics.FromImage(image))
            using (Brush paper = new SolidBrush(panel))
            using (Brush mark = new SolidBrush(ink))
            using (Pen border = new Pen(ink))
            using (Font font = new Font("Segoe UI", size.Height * 0.8f, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var center = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
            {
                graphics.SmoothingMode = SmoothingMode.AntiAlias;
                var circle = new RectangleF(1, 1, size.Width - 2, size.Height - 2);
                graphics.FillEllipse(paper, circle);
                graphics.DrawEllipse(border, circle);
                graphics.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                graphics.DrawString("π", font, mark, new RectangleF(0, -1, size.Width, size.Height), center);
            }
            return image;
        }

        internal static Icon Icon(Size size, Color panel, Color ink)
        {
            using (Bitmap image = Image(size, panel, ink))
            {
                IntPtr handle = image.GetHicon();
                try { using (var icon = System.Drawing.Icon.FromHandle(handle)) { return (Icon)icon.Clone(); } }
                finally { DestroyIcon(handle); }
            }
        }
    }
}
