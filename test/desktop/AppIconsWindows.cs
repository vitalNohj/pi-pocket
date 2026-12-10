using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;

// Use Windows' icon loader, not the build inputs, to read the artwork in the EXEs and the open window.
static class AppIconsWindows
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern uint PrivateExtractIconsW(string file, int index, int width, int height,
        out IntPtr icon, IntPtr iconId, uint count, uint flags);

    [DllImport("user32.dll")]
    static extern bool DestroyIcon(IntPtr icon);

    [DllImport("user32.dll")]
    static extern uint GetDpiForWindow(IntPtr window);

    [DllImport("user32.dll")]
    static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, IntPtr lParam,
        uint flags, uint timeout, out IntPtr result);

    static byte[] Pixels(Icon icon)
    {
        using (Bitmap bitmap = icon.ToBitmap())
        using (MemoryStream png = new MemoryStream())
        {
            bitmap.Save(png, ImageFormat.Png);
            return png.ToArray();
        }
    }

    static byte[] Extract(string file, int size)
    {
        IntPtr handle;
        uint count = PrivateExtractIconsW(file, 0, size, size, out handle, IntPtr.Zero, 1, 0);
        if (count != 1 || handle == IntPtr.Zero)
        {
            throw new InvalidOperationException("Windows could not extract a " + size + " px icon from " + file);
        }

        try { using (Icon icon = Icon.FromHandle(handle)) { return Pixels(icon); } }
        finally { DestroyIcon(handle); }
    }

    static void Match(string label, int size, byte[] expected, byte[] actual)
    {
        if (!expected.SequenceEqual(actual))
        {
            throw new InvalidOperationException(label + " does not use the primary " + size + " px icon");
        }
        Console.WriteLine("Matched {0} at {1} px", label, size);
    }

    static void Main(string[] args)
    {
        string reference = args[0];
        if (args[1] == "--window")
        {
            IntPtr window = new IntPtr(long.Parse(args[2]));
            uint dpi = GetDpiForWindow(window);
            // WM_GETICON returns borrowed handles for the small caption and large switching icons.
            for (int kind = 0; kind <= 1; kind++)
            {
                IntPtr handle;
                if (SendMessageTimeout(window, 0x007f, new IntPtr(kind), new IntPtr(dpi), 2, 2000, out handle) == IntPtr.Zero ||
                    handle == IntPtr.Zero)
                {
                    throw new InvalidOperationException("The running window did not supply icon " + kind);
                }
                using (Icon icon = Icon.FromHandle(handle))
                {
                    Match("window icon " + kind, icon.Width, Extract(reference, icon.Width), Pixels(icon));
                }
            }
            return;
        }

        foreach (int size in new[] { 16, 24, 32, 48, 64, 128, 256 })
        {
            byte[] expected = Extract(reference, size);
            foreach (string file in args.Skip(1))
            {
                Match(Path.GetFileName(file), size, expected, Extract(file, size));
            }
        }
    }
}
