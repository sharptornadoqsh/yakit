import { describe, expect, it, vi } from 'vitest'
import { registerIndustrialDrawingHandlers, titleCandidate } from '../handlers/industrialDrawings'

const source = '核对图册.pdf'
const line = (t, x, y, w, h) => [{ t, x, y, w, h }]
const page = (lines) => ({ page: 2, width: 1000, height: 600, lines })

describe('工控标题栏候选', () => {
  it('活塞杆右侧标题与明细分开，OCR 不完整的图号不得用另一行的物料号顶替', () => {
    const input = page([
      line('UD-19', 460, 150, 60, 15),
      line('活塞杆140×700', 770, 335, 120, 17),
      line('H〔×300TY-OI', 770, 425, 120, 16),
    ])
    expect(titleCandidate(input, source)).toMatchObject({ name: '活塞杆140×700', drawingNumber: '', page: 2 })
    input.lines[2] = line('TEST300_TY-01', 770, 425, 120, 17)
    expect(titleCandidate(input, source).drawingNumber).toBe('TEST300_TY-01')
  })
  it('读取底部标题，不把明细表首行当成本页零件', () => {
    const input = page([
      line('AA01.2-3', 450, 110, 105, 15),
      line('清单明细', 630, 110, 80, 19),
      line('BZ23．81一2', 610, 292, 130, 17),
      line('示例组件', 450, 305, 119, 35),
    ])
    expect(titleCandidate(input, source)).toEqual({
      page: 2,
      drawingNumber: 'BZ23.81-2',
      name: '示例组件',
      sourceName: source,
    })
  })
  it('保留页码和来源，不用文件名或表头猜测部件名与图号', () => {
    expect(titleCandidate(page([]), source)).toEqual({ page: 2, drawingNumber: '', name: '', sourceName: source })
    expect(titleCandidate(page([line('AY7·12', 620, 305, 80, 12), line('重量', 550, 320, 30, 18)]), source).name).toBe(
      '',
    )
  })
  it('只注册图纸通道，并在解析前验证调用窗口', async () => {
    const ipcMain = { removeHandler: vi.fn(), handle: vi.fn() }
    const assertTrustedAppSender = vi.fn(() => {
      throw new Error('来源不符')
    })
    registerIndustrialDrawingHandlers({ ipcMain, assertTrustedAppSender })
    const [channel, callback] = ipcMain.handle.mock.calls[0]
    expect(channel).toBe('industrial:identify-drawing')
    await expect(callback({}, 'other.pdf')).rejects.toThrow('来源不符')
  })
})
