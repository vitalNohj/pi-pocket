# WebView2's popup does not always expose menu rows to UI Automation.
# Read the captured menu with Windows OCR, not fixed coordinates or simulated shortcuts.
param([string]$ImagePath, [string]$Label, [int]$X, [int]$Y, [string]$ExcludedLabel)
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
[void][Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType=WindowsRuntime]
[void][Windows.Media.Ocr.OcrResult, Windows.Media.Ocr, ContentType=WindowsRuntime]
[void][Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]

$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1

function Wait-Operation($Operation, [Type]$ResultType) {
    $task = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
    $task.GetAwaiter().GetResult()
}

$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US'))
if ($null -eq $engine) { throw 'Windows OCR needs the English language on the installer runner.' }
$file = Wait-Operation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImagePath)) ([Windows.Storage.StorageFile])
$stream = Wait-Operation ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
try {
    $decoder = Wait-Operation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $format = [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8
    $alpha = [Windows.Graphics.Imaging.BitmapAlphaMode]::Ignore
    $bitmap = Wait-Operation ($decoder.GetSoftwareBitmapAsync($format, $alpha)) ([Windows.Graphics.Imaging.SoftwareBitmap])
    try {
        $result = Wait-Operation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    } finally { $bitmap.Dispose() }
} finally { $stream.Dispose() }

function Find-MenuCommand([string]$Command) {
    # Permit an accelerator after the label, but do not match a different command such as Paste as plain text.
    $labelText = $Command -replace '[.\u2026]+$', ''
    $pattern = '^' + [regex]::Escape($labelText) + '[.\u2026]*(?:\s+(?:Ctrl|Alt|Shift|Win)\s*\+\s*.+)?$'
    foreach ($line in $result.Lines) {
        if ($line.Text.Trim() -notmatch $pattern) { continue }
        # Windows PowerShell can enumerate this WinRT collection, but indexing it as an array
        # does not reliably give one word for a multi-word line.
        foreach ($word in $line.Words) {
            $bounds = $word.BoundingRect
            $centerX = [int]($bounds.X + $bounds.Width / 2)
            $centerY = [int]($bounds.Y + $bounds.Height / 2)
            if ([Math]::Abs($centerX - $X) -lt 360 -and [Math]::Abs($centerY - $Y) -lt 450) {
                return "$centerX $centerY"
            }
            break
        }
    }
}

if ($ExcludedLabel -and (Find-MenuCommand $ExcludedLabel)) {
    throw "The untrusted frame menu displayed '$ExcludedLabel' in $ImagePath."
}
$point = Find-MenuCommand $Label
if (!$point) { throw "The native menu did not display '$Label' in $ImagePath. Visible text: $($result.Text)" }
$point
