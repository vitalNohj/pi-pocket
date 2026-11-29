using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace PiPocket
{
    // A visible microphone indicator that never activates or intercepts clicks.
    sealed class DictationPill : Form
    {
        readonly Label caption = new Label { Dock = DockStyle.Top, Height = 25, TextAlign = ContentAlignment.MiddleCenter };
        readonly Label words = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, AutoEllipsis = true };
        int level;

        internal DictationPill()
        {
            Text = "Pi Pocket Dictation";
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.Dpi;
            Padding = new Padding(22, 4, 22, 15);
            BackColor = Color.FromArgb(34, 29, 34);
            ForeColor = Color.White;
            Font = SystemFonts.MessageBoxFont;
            Controls.Add(words);
            Controls.Add(caption);
            ClientSize = new Size(510, 104);
        }

        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams
        {
            get { var p = base.CreateParams; p.ExStyle |= 0x080000A0; return p; } // NOACTIVATE | TOOLWINDOW | TRANSPARENT
        }

        protected override void WndProc(ref Message message)
        {
            if (message.Msg == 0x84) { message.Result = new IntPtr(-1); return; } // HTTRANSPARENT
            base.WndProc(ref message);
        }

        internal void Place()
        {
            Point pointer = Cursor.Position;
            Rectangle work = Screen.FromPoint(pointer).WorkingArea;
            Width = Math.Min(Width, work.Width - 24);
            Location = new Point(work.Left + (work.Width - Width) / 2,
                pointer.Y >= work.Top + work.Height / 2 ? work.Top + 16 : work.Bottom - Height - 16);
            using (var path = new GraphicsPath())
            {
                const int corner = 20;
                path.AddArc(0, 0, corner, corner, 180, 90);
                path.AddArc(Width - corner, 0, corner, corner, 270, 90);
                path.AddArc(Width - corner, Height - corner, corner, corner, 0, 90);
                path.AddArc(0, Height - corner, corner, corner, 90, 90);
                path.CloseFigure();
                Region old = Region;
                Region = new Region(path);
                if (old != null) { old.Dispose(); }
            }
        }

        internal void Status(string text) { caption.Text = text; }
        internal void Words(string text) { words.Text = text; }
        internal void Meter(int value) { level = value; Invalidate(); }

        protected override void OnPaint(PaintEventArgs args)
        {
            base.OnPaint(args);
            int width = ClientSize.Width - 44;
            args.Graphics.FillRectangle(Brushes.DimGray, 22, ClientSize.Height - 11, width, 4);
            if (level > 0) { args.Graphics.FillRectangle(Brushes.LightCoral, 22, ClientSize.Height - 11, width * level / 100, 4); }
        }
    }
}
