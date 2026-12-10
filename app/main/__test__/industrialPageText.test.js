// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import mod from '../handlers/industrialPageText'

const { createPageTextReader, readPageSections } = mod
let dir
const pdf = () => path.join(dir, '普通 & 资料.pdf')
const png = () => path.join(dir, '中文图片.png')
function mockPng(w = 640, h = 480) {
  const b = Buffer.alloc(24)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(b)
  b.write('IHDR', 12)
  b.writeUInt32BE(w, 16)
  b.writeUInt32BE(h, 20)
  return b
}
function windows(items) {
  const run = vi.fn().mockResolvedValue({ stdout: items.map((i) => JSON.stringify(i)).join('\n'), stderr: '' })
  return { read: createPageTextReader({ platform: 'win32', run }), run }
}
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'industrial-page-text-'))
  // 这些标头只用于调用边界测试，不充当真实图像解码用例。
  await fs.writeFile(pdf(), '%PDF-1.7\n')
  await fs.writeFile(png(), mockPng())
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})
describe('工业资料整页识别边界', () => {
  it('每页独立定位，含空格/特殊字符的原件路径不拼入命令文本', async () => {
    const { read, run } = windows([
      { count: 2 },
      { page: 1, text: ' 工控资料首页 ' },
      { page: 2, text: '第二页资料\n表格原文' },
    ])
    expect(await read(pdf(), '.pdf')).toEqual([
      { location: 'PDF 第 1 页（全页 OCR）', text: '工控资料首页' },
      { location: 'PDF 第 2 页（全页 OCR）', text: '第二页资料\n表格原文' },
    ])
    const [, args, opts] = run.mock.calls[0]
    expect(args.join(' ')).not.toContain(pdf())
    expect(opts.env.INDUSTRIAL_OCR_INPUT).toBe(pdf())
    expect(opts.timeout).toBeGreaterThan(0)
    expect(opts.maxBuffer).toBeLessThanOrEqual(8 * 1024 * 1024)
  })
  it('不吞掉空页，不截断不完整或超过上限的文件', async () => {
    const { read } = windows([
      { count: 3 },
      { page: 1, text: '正文' },
      { page: 2, text: '— …' },
      { page: 3, text: ' ' },
    ])
    await expect(read(pdf())).rejects.toThrow('第 2、3 页')
    await expect(windows([{ count: 1 }, { page: 2, text: '甲' }]).read(pdf())).rejects.toThrow('顺序')
    await expect(windows([{ error: 'PAGE_LIMIT', page: 0 }]).read(pdf())).rejects.toThrow('40 页')
    await expect(windows([{ count: 1 }, { page: 1, text: '字'.repeat(1_000_001) }]).read(pdf())).rejects.toThrow(
      '100 万',
    )
  })
  it('缺中文语言包、加密或解码失败时，不把错误文字存成正文', async () => {
    await expect(windows([{ error: 'NO_LANGUAGE', page: 0 }]).read(pdf())).rejects.toThrow('语言包')
    await expect(windows([{ error: 'DECODE', page: 4 }]).read(pdf())).rejects.toThrow('第 4 页')
    const read = createPageTextReader({
      platform: 'win32',
      run: async () => {
        throw Object.assign(new Error('原始命令/路径'), { killed: true })
      },
    })
    await expect(read(pdf())).rejects.toThrow('超时或被终止')
  })
  it('先检查原件类型和像素，不调用解码器处理超大、损坏或伪装的图片', async () => {
    const { read, run } = windows([{ count: 1 }, { page: 1, text: '图像文字' }])
    await expect(read(png(), '.png')).resolves.toEqual([{ location: '图片 第 1 页（全页 OCR）', text: '图像文字' }])
    run.mockClear()
    await fs.writeFile(png(), mockPng(18000, 19000))
    await expect(read(png())).rejects.toThrow('尺寸')
    await expect(read(png(), '.pdf')).rejects.toThrow('扩展名')
    await fs.writeFile(pdf(), 'not a PDF')
    await expect(read(pdf())).rejects.toThrow('不是 PDF')
    const bad = path.join(dir, '损坏.jpeg')
    await fs.writeFile(bad, Buffer.from([0xff, 0xd8, 0xff]))
    await expect(read(bad)).rejects.toThrow('图片格式')
    await expect(read('example.png', '.png')).rejects.toThrow('绝对路径')
    expect(run).not.toHaveBeenCalled()
  })
  it('非 Windows 仅在系统文本工具可用时读取 PDF 的文本层，并保留换页', async () => {
    let mock = { stdout: '正文 A\f正文 B\f', stderr: '' }
    const run = vi.fn(async () => mock),
      read = createPageTextReader({ platform: 'linux', run })
    expect((await read(pdf())).map((r) => r.location)).toEqual(['PDF 第 1 页（文本层）', 'PDF 第 2 页（文本层）'])
    expect(run.mock.calls[0][0]).toBe('pdftotext')
    mock = { stdout: '正文\f\f', stderr: '' }
    await expect(read(pdf())).rejects.toThrow('第 2 页')
    mock = { stdout: '正文\f'.repeat(41), stderr: '' }
    await expect(read(pdf())).rejects.toThrow('40 页')
    run.mockRejectedValue(Object.assign(new Error('not found'), { code: 'ENOENT' }))
    await expect(read(pdf())).rejects.toThrow('pdftotext')
  })
  it('非 Windows 图片需要本地简体中文模型，不把语言回退当作成功', async () => {
    const f = path.join(dir, '样图.jpg')
    await fs.writeFile(f, Buffer.from('ffd8ffc00008080008000c01ffd9', 'hex'))
    const run = vi.fn(async () => ({ stdout: '校验样图', stderr: '' })),
      read = createPageTextReader({ platform: 'darwin', run })
    const out = await read(f)
    expect(out[0].text).toBe('校验样图')
    expect(run.mock.calls[0].slice(0, 2)).toEqual(['tesseract', [f, 'stdout', '-l', 'chi_sim', '--psm', '3']])
    run.mockResolvedValue({ stdout: 'fallback', stderr: 'Error opening data file chi_sim.traineddata' })
    await expect(read(f)).rejects.toThrow('未能加载简体中文')
  })
})

// 仅在显式指定本机已有的测试原件时执行，不安装语言包或下载文档。
it.runIf(process.platform === 'win32' && !!process.env.INDUSTRIAL_FULLPAGE_TEST_PDF)(
  '实际 Windows WinRT 读取扫描样本，返回每页出处',
  async () => {
    const sections = await readPageSections(process.env.INDUSTRIAL_FULLPAGE_TEST_PDF, '.pdf')
    expect(sections.length).toBeGreaterThan(0)
    expect(sections.every((s, i) => s.location === 'PDF 第 ' + (i + 1) + ' 页（全页 OCR）' && s.text.trim())).toBe(true)
  },
  185000,
)
