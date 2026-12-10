// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { applyConfirmedDrawingFacts, drawingSourceRef, identifyDrawing } from '../documentAdapter'
import { createWorkflow, setPartFact, type PartSpec } from '../cardWorkflow'

const manifest = (rows: unknown) => new File([JSON.stringify(rows)], '图纸明细.json')
const row = { page: 3, name: '示例件', drawingNumber: 'AB.17', sourceName: '图册.pdf' }
const dimension = {
  field: '样例宽度',
  value: '25.0',
  unit: 'mm',
  page: 3,
  location: '右侧 A 区',
  excerpt: '样例宽度 25.0 mm。',
}
const label = { field: '样例标签', value: '甲类', unit: '无', page: 3, location: '明细栏', excerpt: '标签：甲类。' }
const extended = { ...row, revision: 'B', facts: [dimension, label] }
async function setup() {
  const [drawing] = await identifyDrawing(manifest([extended]))
  const part: PartSpec = {
    id: 'local-1',
    name: row.name,
    drawingNumber: row.drawingNumber,
    source: drawingSourceRef(drawing),
    drawingRevision: 'B',
    cardKinds: ['machining'],
    requiredFields: [],
  }
  return {
    drawing,
    part,
    state: createWorkflow([part, { ...part, id: 'local-2' }], ['甲库']),
    pending: { drawing, partId: part.id },
  }
}

describe('图纸文件适配', () => {
  it('清单保留图纸页号、声明来源和实际导入文件', async () => {
    await expect(identifyDrawing(manifest([row]))).resolves.toEqual([
      { ...row, sourceName: '图册.pdf（清单：图纸明细.json）' },
    ])
    await expect(identifyDrawing(manifest([{ ...row, page: 0 }]))).rejects.toThrow('第 1 条')
    await expect(identifyDrawing(manifest([]))).rejects.toThrow()
    await expect(identifyDrawing(new File(['x'], 'input.json'))).rejects.toThrow('JSON')
  })
  it('PDF 走宿主能力；没有宿主时不伪造结果', async () => {
    const file = new File([], '新图.pdf')
    const detect = vi.fn().mockResolvedValue([extended])
    try {
      vi.stubGlobal('window', { industrialDesktop: { identifyDrawing: detect } })
      await expect(identifyDrawing(file)).resolves.toEqual([row])
      expect(detect).toHaveBeenCalledWith(file)
      vi.stubGlobal('window', {})
      await expect(identifyDrawing(file)).rejects.toThrow('没有离线 PDF')
      await expect(identifyDrawing(new File([], 'input.bmp'))).rejects.toThrow('PDF')
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('清单事实保留原始值、单位、图纸位置与出处，未确认时完全不回填', async () => {
    const { drawing, part, state, pending } = await setup()
    expect(drawing.facts).toEqual(extended.facts)
    expect(applyConfirmedDrawingFacts(state, part.id, pending, false)).toBe(state)
    const next = applyConfirmedDrawingFacts(state, part.id, pending, true)
    expect(next.facts[part.id]['样例宽度'].value).toBe('25.0 mm')
    const provenance = next.facts[part.id]['样例宽度'].source
    for (const expected of ['图纸明细.json', '图册.pdf', '第 3 页', 'AB.17', 'B', '右侧 A 区', '样例宽度 25.0 mm。'])
      expect(provenance).toContain(expected)
    expect(next.facts[part.id]['样例标签'].value).toBe('甲类')
    expect(next.parts[0].requiredFields).toEqual(['样例宽度', '样例标签'])
    expect(next.facts['local-2']).toBeUndefined()
    expect(applyConfirmedDrawingFacts(next, part.id, pending, true)).toBe(next)
  })
  it('字段、值、单位、页位和摘录均须有效；不把另一数值的一部分当作证据', async () => {
    for (const bad of [
      { ...dimension, field: ' ' },
      { ...dimension, field: 'drawingRevision' },
      { ...dimension, value: 25 },
      { ...dimension, unit: '' },
      { ...dimension, location: '' },
      { ...dimension, excerpt: '' },
      { ...dimension, excerpt: '宽度 125.0 mm' },
      { ...dimension, excerpt: '宽度 -25.0 mm' },
      { ...dimension, excerpt: '宽度 25.01 mm' },
      { ...dimension, excerpt: '宽度 25.0 cm' },
      { ...dimension, unit: 'm' },
      { ...dimension, page: 4 },
      { ...dimension, sourceName: '别册.pdf' },
      { ...dimension, drawingNumber: '另一件' },
      { ...dimension, revision: 'C' },
    ])
      await expect(identifyDrawing(manifest([{ ...extended, facts: [bad] }]))).rejects.toThrow()
    await expect(identifyDrawing(manifest([{ ...row, facts: [dimension] }]))).rejects.toThrow('修订')
  })
  it('拒绝行内、跨行的重复申报与冲突；原图修订不同则独立保留', async () => {
    await expect(identifyDrawing(manifest([{ ...extended, facts: [label, label] }]))).rejects.toThrow('重复')
    const second = { ...extended, page: 4, facts: [{ ...label, value: '乙类', page: 4, excerpt: '标签乙类' }] }
    await expect(identifyDrawing(manifest([extended, second]))).rejects.toThrow('重复')
    await expect(identifyDrawing(manifest([extended, { ...second, revision: 'C' }]))).resolves.toHaveLength(2)
  })
  it('核定清单不能借给同名同图号的另一实例、另一版或不同页；已更正身份也必须重新核对', async () => {
    const { drawing, part, state, pending } = await setup()
    expect(() => applyConfirmedDrawingFacts(state, 'local-2', pending, true)).toThrow('实例')
    for (const changed of [
      { name: '另一件' },
      { drawingNumber: '另一图号' },
      { revision: '另一版' },
      { page: 4 },
      { sourceName: '另一文件.pdf' },
    ]) {
      expect(() =>
        applyConfirmedDrawingFacts(state, part.id, { ...pending, drawing: { ...drawing, ...changed } }, true),
      ).toThrow('变化')
    }
    const corrected = setPartFact(state, part.id, 'drawingRevision', 'C', '修订记录')
    expect(() => applyConfirmedDrawingFacts(corrected, part.id, pending, true)).toThrow('变化')
  })
  it('不静默覆盖手工事实，失败不写入部分结果', async () => {
    const { part, state, pending } = await setup()
    const manual = setPartFact(state, part.id, label.field, '乙类', '工艺员复核记录')
    expect(() => applyConfirmedDrawingFacts(manual, part.id, pending, true)).toThrow('已有事实')
    expect(manual.facts[part.id][dimension.field]).toBeUndefined()
    expect(manual.facts[part.id][label.field].value).toBe('乙类')
  })
})
