// 用 Windows 自带的 PDF 解码与已安装的中文识别器，无网络请求或额外进程依赖。
module.exports = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
$null = [Windows.Data.Pdf.PdfPageRenderOptions,Windows.Data.Pdf,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
$methods = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1
}
$op = $methods | Where-Object { $_.IsGenericMethod -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1' } | Select-Object -First 1
$action = $methods | Where-Object { -not $_.IsGenericMethod -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
function AwaitValue($request, $type) {
  $task = $op.MakeGenericMethod($type).Invoke($null, @($request))
  $task.GetAwaiter().GetResult()
}
$lang = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | Where-Object { $_.LanguageTag -like 'zh*' } | Select-Object -First 1
if (-not $lang) { throw '未安装 Windows 中文 OCR 语言包。' }
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
$file = AwaitValue ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:INDUSTRIAL_DRAWING_PATH)) ([Windows.Storage.StorageFile])
$pdf = AwaitValue ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
if ($pdf.PageCount -gt 100) { throw '单次最多识别 100 页，请分批导入。' }
$retry = @()
if ($env:INDUSTRIAL_RETRY_PAGES) { $retry = @($env:INDUSTRIAL_RETRY_PAGES.Split(',') | ForEach-Object { [int]$_ }) }
for ($n = 0; $n -lt $pdf.PageCount; $n++) {
  if ($retry.Count -gt 0 -and $retry -notcontains ($n + 1)) { continue }
  $page = $pdf.GetPage($n)
  $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
  $bitmap = $null
  try {
    $opts = [Windows.Data.Pdf.PdfPageRenderOptions]::new()
    $rect = $opts.SourceRect
    $left = 0.58; $top = 0.76; $width = 2000
    if ($page.Size.Height -gt $page.Size.Width) { $left = 0.31; $top = 0.60; $width = 1450 }
    if ($retry.Count -gt 0) { $left = 0.35; $top = 0.55; $width = 1700 }
    if ($env:INDUSTRIAL_ROD_DETAIL -eq '1') { $left = 0; $top = 0.56; $width = 1800 }
    $rect.X = $page.Size.Width * $left; $rect.Y = $page.Size.Height * $top
    $rect.Width = $page.Size.Width * (1-$left); $rect.Height = $page.Size.Height * (1-$top)
    $opts.SourceRect = $rect; $opts.DestinationWidth = $width
    $opts.DestinationHeight = [uint32][Math]::Max(1, [Math]::Min(2600, $width * $rect.Height / $rect.Width))
    $task = $action.Invoke($null, @($page.RenderToStreamAsync($stream, $opts)))
    $null = $task.GetAwaiter().GetResult()
    $stream.Seek(0)
    $decoder = AwaitValue ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = AwaitValue ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = AwaitValue ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $lines = @($result.Lines | ForEach-Object {
      ,@($_.Words | ForEach-Object {
        $r = $_.BoundingRect
        [ordered]@{t=$_.Text;x=[int]$r.X;y=[int]$r.Y;w=[int]$r.Width;h=[int]$r.Height}
      })
    })
    [ordered]@{page=$n+1; width=$bitmap.PixelWidth; height=$bitmap.PixelHeight; lines=$lines} | ConvertTo-Json -Depth 5 -Compress
  } finally {
    if ($bitmap) { $bitmap.Dispose() }
    $stream.Dispose()
    $page.Dispose()
  }
}
`
