const fs = require('node:fs/promises')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const MAX_PAGES = 40,
  MAX_BYTES = 64 * 1024 * 1024,
  MAX_PIXELS = 40_000_000,
  MAX_TEXT = 1_000_000
const options = { windowsHide: true, timeout: 180000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }

// 文件名只通过环境传给 WinRT。整个 PDF 页面和图片都用于 OCR，不复用图名/图号的标题栏裁剪。
const windowsWorker = String.raw`
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$n=0
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
  $null=[Windows.Storage.FileAccessMode,Windows.Storage,ContentType=WindowsRuntime]
  $null=[Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
  $null=[Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
  $null=[Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
  $null=[Windows.Data.Pdf.PdfPageRenderOptions,Windows.Data.Pdf,ContentType=WindowsRuntime]
  $null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
  $null=[Windows.Graphics.Imaging.BitmapTransform,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
  $null=[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
  $null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
  $null=[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
  $methods=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1}
  $op=$methods | Where-Object {$_.IsGenericMethod -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation?1'} | Select-Object -First 1
  $action=$methods | Where-Object {-not $_.IsGenericMethod -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'} | Select-Object -First 1
  function AwaitValue($request,$type){$op.MakeGenericMethod($type).Invoke($null,@($request)).GetAwaiter().GetResult()}
  $language=[Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | Where-Object {$_.LanguageTag -like 'zh*'} | Select-Object -First 1
  if(-not $language){throw 'NO_LANGUAGE'}
  $engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
  if(-not $engine){throw 'NO_LANGUAGE'}
  $file=AwaitValue ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:INDUSTRIAL_OCR_INPUT)) ([Windows.Storage.StorageFile])
  $pdf=$null; $count=1
  if($env:INDUSTRIAL_OCR_TYPE -eq '.pdf'){
    $pdf=AwaitValue ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
    $count=$pdf.PageCount
  }
  if($count -lt 1 -or $count -gt 40){throw 'PAGE_LIMIT'}
  [ordered]@{count=$count} | ConvertTo-Json -Compress
  $total=0
  for($n=1;$n -le $count;$n++){
    $stream=$null;$bitmap=$null;$page=$null
    try {
      if($pdf){
        $page=$pdf.GetPage($n-1)
        $stream=[Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
        $params=[Windows.Data.Pdf.PdfPageRenderOptions]::new()
        $w=$page.Size.Width;$h=$page.Size.Height
        if($w -le 0 -or $h -le 0){throw 'DIMENSIONS'}
        $scale=2300/[Math]::Max($w,$h)
        $params.DestinationWidth=[uint32][Math]::Max(1,[Math]::Round($w*$scale))
        $params.DestinationHeight=[uint32][Math]::Max(1,[Math]::Round($h*$scale))
        $null=$action.Invoke($null,@($page.RenderToStreamAsync($stream,$params))).GetAwaiter().GetResult()
        $stream.Seek(0)
      }else{
        $stream=AwaitValue ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
      }
      $decoder=AwaitValue ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $w=$decoder.PixelWidth;$h=$decoder.PixelHeight
      if($decoder.FrameCount -ne 1 -or [double]$w*$h -gt 40000000 -or $w -le 0 -or $h -le 0){throw 'DIMENSIONS'}
      $limit=[Math]::Min([Windows.Media.Ocr.OcrEngine]::MaxImageDimension,3600)
      $scale=[Math]::Min(1.0,$limit/[Math]::Max($w,$h))
      $transform=[Windows.Graphics.Imaging.BitmapTransform]::new()
      $transform.ScaledWidth=[uint32][Math]::Max(1,[Math]::Round($w*$scale))
      $transform.ScaledHeight=[uint32][Math]::Max(1,[Math]::Round($h*$scale))
      $bitmap=AwaitValue ($decoder.GetSoftwareBitmapAsync('Bgra8','Premultiplied',$transform,'RespectExifOrientation','DoNotColorManage')) ([Windows.Graphics.Imaging.SoftwareBitmap])
      $result=AwaitValue ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
      $lines=@(foreach($line in $result.Lines){
        $buffer=[Text.StringBuilder]::new();$previous=$null
        foreach($word in $line.Words){
          if($previous){
            $r=$previous.BoundingRect;$gap=$word.BoundingRect.X-$r.X-$r.Width
            if($gap -gt $r.Height*0.65 -or ($previous.Text -match '[A-Za-z0-9]$' -and $word.Text -match '^[A-Za-z0-9]')){
              $null=$buffer.Append(' ')
            }
          }
          $null=$buffer.Append($word.Text);$previous=$word
        }
        $buffer.ToString()
      })
      $text=[string]::Join([char]10,$lines).Trim(); $total+=$text.Length
      if($total -gt 1000000){throw 'TEXT_LIMIT'}
      [ordered]@{page=$n;text=$text} | ConvertTo-Json -Compress
    }finally{if($bitmap){$bitmap.Dispose()};if($stream){$stream.Dispose()};if($page){$page.Dispose()}}
  }
}catch{
  $reason=$_.Exception.Message
  if($reason -notin @('NO_LANGUAGE','PAGE_LIMIT','DIMENSIONS','TEXT_LIMIT')){$reason='DECODE'}
  [ordered]@{error=$reason;page=$n} | ConvertTo-Json -Compress
}
`

async function inspectFile(file, ext) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('请选择本地绝对路径的原件。')
  const type = path.extname(file).toLowerCase()
  if (!['.pdf', '.png', '.jpg', '.jpeg'].includes(type) || type !== (ext || type).toLowerCase())
    throw new Error('只支持 PDF、PNG、JPG 和 JPEG，且扩展名必须匹配。')
  let handle
  try {
    handle = await fs.open(file, 'r')
  } catch {
    throw new Error('原件不可读或已移动。')
  }
  try {
    const st = await handle.stat()
    if (!st.isFile() || !st.size || st.size > MAX_BYTES) throw new Error('原件必须是 1 字节至 64 MiB 的普通文件。')
    const b = Buffer.alloc(Math.min(st.size, 1024 * 1024)),
      { bytesRead } = await handle.read(b, 0, b.length, 0)
    if (type === '.pdf') {
      if (!b.subarray(0, Math.min(1024, bytesRead)).includes('%PDF-')) throw new Error('文件内容不是 PDF。')
      return type
    }
    let w, h
    if (
      type === '.png' &&
      bytesRead >= 24 &&
      b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
      b.toString('ascii', 12, 16) === 'IHDR'
    ) {
      w = b.readUInt32BE(16)
      h = b.readUInt32BE(20)
    } else if (type !== '.png' && b[0] === 0xff && b[1] === 0xd8) {
      let at = 2
      while (at + 4 <= bytesRead && b[at] === 0xff) {
        while (at < bytesRead && b[at] === 0xff) at++
        const marker = b[at++]
        if (at + 2 > bytesRead || marker === 0xda || marker === 0xd9) break
        const len = b.readUInt16BE(at)
        if (len < 2 || at + len > bytesRead) break
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && len >= 7) {
          h = b.readUInt16BE(at + 3)
          w = b.readUInt16BE(at + 5)
          break
        }
        at += len
      }
    }
    if (!w || !h || w * h > MAX_PIXELS || Math.max(w, h) > 32000)
      throw new Error('图片格式或尺寸无效，或超过 4000 万像素/单边 32000 像素限制。')
    return type
  } finally {
    await handle.close()
  }
}

function createPageTextReader({ platform = process.platform, run = promisify(execFile) } = {}) {
  return async function readPageSections(file, ext) {
    if (platform === 'win32' && typeof file === 'string' && /^[\\/]{2}/.test(file))
      throw new Error('请选择本机磁盘上的资料，不接受网络共享路径。')
    const type = await inspectFile(file, ext)
    const isPdf = type === '.pdf'
    let texts, mode
    try {
      if (platform === 'win32') {
        const exe = path.win32.join(
          process.env.SystemRoot || 'C:\\Windows',
          'System32',
          'WindowsPowerShell',
          'v1.0',
          'powershell.exe',
        )
        const { stdout } = await run(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsWorker], {
          ...options,
          env: { ...process.env, INDUSTRIAL_OCR_INPUT: file, INDUSTRIAL_OCR_TYPE: type },
        })
        let result
        try {
          result = stdout
            .trim()
            .split(/\r?\n/)
            .filter(Boolean)
            .map((s) => JSON.parse(s))
        } catch {
          throw new Error('系统识别器返回了损坏的页数据。')
        }
        const error = result.find((x) => x?.error)
        if (error) {
          const causes = {
            NO_LANGUAGE: '未安装 Windows 中文 OCR 语言包。',
            PAGE_LIMIT: '单文件允许 1 至 40 页。',
            DIMENSIONS: '图片尺寸或帧数不受支持。',
            TEXT_LIMIT: '识别正文超过 100 万字符。',
            DECODE: '系统不能读取该页；请检查原件是否损坏或加密。',
          }
          throw new Error(
            (error.page > 0 ? '第 ' + error.page + ' 页：' : '') + (causes[error.error] || '系统识别器失败。'),
          )
        }
        const [header, ...pages] = result
        if (
          !Number.isInteger(header?.count) ||
          header.count < 1 ||
          header.count > MAX_PAGES ||
          pages.length !== header.count ||
          pages.some((p, i) => p?.page !== i + 1 || typeof p.text !== 'string')
        )
          throw new Error('系统识别结果缺页或顺序不完整，未接收部分正文。')
        texts = pages.map((p) => p.text)
        mode = '全页 OCR'
      } else if (isPdf) {
        const { stdout } = await run(
          'pdftotext',
          ['-f', '1', '-l', String(MAX_PAGES + 1), '-layout', '-enc', 'UTF-8', file, '-'],
          options,
        )
        texts = stdout.split('\f')
        if (texts.length > 1 && !texts.at(-1).trim()) texts.pop()
        mode = '文本层'
      } else {
        const { stdout, stderr } = await run('tesseract', [file, 'stdout', '-l', 'chi_sim', '--psm', '3'], options)
        if (/failed loading language|error opening data file/i.test(stderr))
          throw new Error('本机 Tesseract 未能加载简体中文模型。')
        texts = [stdout]
        mode = '全页 OCR'
      }
    } catch (error) {
      if (error.code === 'ENOENT')
        throw new Error(
          '缺少本地识别工具：' +
            (platform === 'win32'
              ? 'Windows PowerShell / 中文 OCR'
              : isPdf
                ? 'pdftotext'
                : 'Tesseract 与 chi_sim 语言包') +
            '。',
        )
      if (error.killed || error.signal) throw new Error('离线识别超时或被终止，未提交部分文件。')
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new Error('识别输出过大，未提交部分文件。')
      if (error.cmd || error.stderr !== undefined) throw new Error('本机离线解析失败；请核对原件、语言包和工具版本。')
      throw error
    }
    if (!texts.length || texts.length > MAX_PAGES) throw new Error('单文件允许 1 至 40 页，请分批核对。')
    const empty = texts.flatMap((t, i) => (/[\p{L}\p{N}]/u.test(t) ? [] : [i + 1]))
    if (empty.length)
      throw new Error(
        '第 ' +
          empty.join('、') +
          ' 页未取得可识别正文，未提交部分文件。' +
          (mode === '文本层' ? '本平台仅读取 PDF 文本层；扫描页需先做本地 OCR。' : '请核对原图或提供清晰副本。'),
      )
    if (texts.reduce((n, t) => n + t.length, 0) > MAX_TEXT) throw new Error('识别正文超过 100 万字符，未提交部分文件。')
    return texts.map((text, i) => ({
      location: (isPdf ? 'PDF' : '图片') + ' 第 ' + (i + 1) + ' 页（' + mode + '）',
      text: text.trim(),
    }))
  }
}
module.exports = { readPageSections: createPageTextReader(), createPageTextReader }
