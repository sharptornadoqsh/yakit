const { execFile } = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const { promisify } = require('node:util')
const ocrScript = require('./industrialDrawingOcr')
const run = promisify(execFile)
const channel = 'industrial:identify-drawing'

function normalizedNumber(text) {
  const value = text
    .normalize('NFKC')
    .replace(/\s/g, '')
    .replace(/[·•。]/g, '.')
    .replace(/[一—–−]/g, '-')
  return /^(?=[A-Z0-9_.-]*\d)[A-Z][A-Z0-9]*(?:[._-][A-Z0-9]+)+$/i.test(value) ? value : ''
}

function titleCandidate(page, sourceName) {
  const lines = page.lines
    .filter((words) => words.length)
    .map((words) => {
      const x = Math.min(...words.map((word) => word.x))
      const y = Math.min(...words.map((word) => word.y))
      const right = Math.max(...words.map((word) => word.x + word.w))
      const bottom = Math.max(...words.map((word) => word.y + word.h))
      return { x, y, right, h: bottom - y, text: words.map((word) => word.t).join('') }
    })
  // 标题栏图区取偏右且靠下的标识，不能拿上方明细表的首条物料充作本页标题。
  const ids = lines
    .filter((row) => row.x >= page.width * 0.4 && row.y >= page.height * 0.16 && normalizedNumber(row.text))
    .sort((a, b) => b.y - a.y)
  const product = lines.find(
    (r) =>
      r.x > page.width * 0.67 &&
      r.y > page.height * 0.42 &&
      /^(?:(?:电液控|内进液|长电液控)?活塞杆|(?:推移)?千斤顶)(?:$|[\d（(φΦQ\s×-])/.test(r.text),
  )
  const id = product ? ids.find((r) => r.y >= product.y && Math.abs(r.x - product.x) < page.width * 0.12) : ids[0]
  const name =
    id &&
    lines
      .filter(
        (row) =>
          row.right <= id.x + id.h * 0.2 &&
          Math.abs(row.y - id.y) <= id.h * 3 &&
          row.y >= id.y - id.h * 0.4 &&
          row.h >= id.h * 0.92 &&
          row.h <= id.h * 4 &&
          id.x - row.right < page.width * 0.32 &&
          /^[\u3400-\u9fff]{1,18}$/u.test(row.text) &&
          !/^(名称|标记|图号|材料|重量|序号|备注|设计|审核|日期|签字|比例|张|记重)$/.test(row.text),
      )
      .sort((a, b) => b.h - a.h)[0]
  return {
    drawingNumber: id ? normalizedNumber(id.text) : '',
    name: product?.text || name?.text || '',
    page: page.page,
    sourceName,
  }
}

async function identifyPdf(sourcePath) {
  if (process.platform !== 'win32') throw new Error('此平台尚未接入离线 PDF 识别，请导入已核对的 JSON 图纸清单。')
  if (
    typeof sourcePath !== 'string' ||
    !/^[a-z]:[\\/]/i.test(sourcePath) ||
    path.extname(sourcePath).toLowerCase() !== '.pdf'
  ) {
    throw new Error('请选择本机磁盘上的 PDF 图纸。')
  }
  const file = await fs.stat(sourcePath)
  if (!file.isFile() || file.size <= 0 || file.size > 64 * 1024 * 1024)
    throw new Error('图纸应为小于等于 64 MiB 的非空 PDF。')
  const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const readPages = async (retryPages = [], detail = false) => {
    const output = await run(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', ocrScript], {
      windowsHide: true,
      timeout: 180000,
      maxBuffer: 16 * 1024 * 1024,
      encoding: 'utf8',
      env: {
        ...process.env,
        INDUSTRIAL_DRAWING_PATH: sourcePath,
        INDUSTRIAL_RETRY_PAGES: retryPages.join(','),
        INDUSTRIAL_ROD_DETAIL: detail ? '1' : '',
      },
    })
    return output.stdout
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const page = JSON.parse(line)
        if (!detail) return titleCandidate(page, path.basename(sourcePath))
        return {
          page: page.page,
          drawingNotes: page.lines
            .map((words) => words.map((w) => w.t).join(''))
            .filter((t) => /调质|材质|材料|表面|硬度|熔覆|[HＨ][BRC]/i.test(t))
            .join('\n'),
        }
      })
  }
  try {
    const rows = await readPages()
    const missing = rows.filter((row) => !row.name || !row.drawingNumber)
    if (missing.length) {
      const retried = new Map((await readPages(missing.map((row) => row.page))).map((row) => [row.page, row]))
      for (const row of missing) {
        const other = retried.get(row.page)
        if (
          other?.name &&
          other.drawingNumber &&
          (!row.name || other.name === row.name) &&
          (!row.drawingNumber || row.drawingNumber === other.drawingNumber)
        ) {
          Object.assign(row, other)
        }
      }
    }
    const rods = rows.filter((row) => row.name.includes('活塞杆')).map((row) => row.page)
    if (rods.length) {
      const details = await readPages(rods, true)
      for (const row of rows) {
        const detail = details.find((d) => d.page === row.page)
        if (detail?.drawingNotes) row.drawingNotes = detail.drawingNotes
      }
    }
    return rows
  } catch (error) {
    if (/未安装 Windows 中文 OCR/.test(error.stderr))
      throw new Error('未安装 Windows 中文 OCR 语言包，请安装后重试或导入 JSON 清单。')
    if (/100 页/.test(error.stderr)) throw new Error('单次最多识别 100 页，请分批导入。')
    throw new Error(
      '本机未能读取该 PDF 的标题栏。请检查 PDF 是否加密及 Windows 中文 OCR 是否可用，或导入已核对的 JSON 清单。',
    )
  }
}

function registerIndustrialDrawingHandlers({ ipcMain, assertTrustedAppSender }) {
  let active = false
  ipcMain.removeHandler(channel)
  ipcMain.handle(channel, async (event, sourcePath) => {
    assertTrustedAppSender(event, channel)
    if (active) throw new Error('正在识别另一份图纸，请稍后重试。')
    active = true
    try {
      return await identifyPdf(sourcePath)
    } finally {
      active = false
    }
  })
}

module.exports = { registerIndustrialDrawingHandlers, identifyPdf, titleCandidate }
