import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorkflow, evaluateCard, recordArtifact } from '../cardWorkflow'
import type { WorkSession } from '../sessionData'
import type * as SessionData from '../sessionData'
import { readSessions, saveSession } from '../sessionData'
import { listLibraries, searchLibraryEntries, extractLibrary } from '../engineAdapter'
import { buildBatchReviewSheet } from '../batchReviewSheet'
import * as records from '../cardRecords'
import IndustrialWorkbench from '../IndustrialWorkbench'
import { reviewError } from '../cardRecords'
import type { ReviewedRule, SourceEntry } from '../cardRecords'

vi.mock('../sessionData', async (load) => ({
  ...(await load<typeof SessionData>()),
  readSessions: vi.fn(),
  saveSession: vi.fn(),
}))
vi.mock('../engineAdapter', () => ({ listLibraries: vi.fn(), searchLibraryEntries: vi.fn(), extractLibrary: vi.fn() }))

const entry: SourceEntry = {
  id: 'r1',
  libraryId: 'active',
  title: '范围要求',
  text: '按工序清单检查。本项无工时定额。本项无需附图。',
  page: 1,
}
const rule: ReviewedRule = {
  partId: 'p1',
  libraryId: 'active',
  entryId: 'r1',
  documentId: '核准规程',
  version: 'A',
  location: '第1页',
  quote: '按工序清单检查。',
  partName: '支架',
  drawingNumber: 'D-1',
  drawingRevision: 'A',
  cardKind: 'assembly',
  role: 'process',
  enabled: true,
  ruleKey: '10',
  sources: [entry],
  lookup: '支架',
  time: { mode: 'not_applicable', excerpt: '本项无工时定额。' },
  sketch: { mode: 'not_applicable', excerpt: '本项无需附图。' },
}
function preparedSession(): WorkSession {
  const part = {
    id: 'p1',
    name: '支架',
    drawingNumber: 'D-1',
    drawingRevision: 'A',
    source: '图纸第1页',
    cardKinds: ['assembly'] as ['assembly'],
    requiredFields: [],
    requiredRuleKeys: { assembly: ['10'] },
    excluded: false,
    reason: '',
  }
  return {
    id: 's1',
    updated: 1,
    scene: 'drawing-cards',
    libraryIds: ['active'],
    drawings: [{ name: '样图.pdf', result: '1页' }],
    candidates: [part],
    flow: createWorkflow([part], ['active']),
    rules: [],
    records: {},
  }
}
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(readSessions).mockResolvedValue([])
  vi.mocked(saveSession).mockResolvedValue()
  vi.mocked(listLibraries).mockResolvedValue([{ id: 'active', name: '现行规程' }])
  vi.mocked(searchLibraryEntries).mockResolvedValue([entry])
})
const nativeShow = HTMLDialogElement.prototype.showModal,
  nativeClose = HTMLDialogElement.prototype.close
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ||= function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close ||= function () {
    this.open = false
  }
})
afterAll(() => {
  HTMLDialogElement.prototype.showModal = nativeShow
  HTMLDialogElement.prototype.close = nativeClose
})
afterEach(cleanup)

describe('工控工作台', () => {
  it('从空库引导导入：暂选文件不是上传，萃取回读不自动选用于本批', async () => {
    vi.mocked(listLibraries)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: '7', name: '现场规程' }])
    vi.mocked(extractLibrary).mockResolvedValueOnce()
    render(<IndustrialWorkbench />)
    await screen.findByText('尚未建立批次')
    fireEvent.click(screen.getByRole('button', { name: '打开资料导入与萃取' }))
    fireEvent.change(screen.getByLabelText('知识库名称'), { target: { value: '现场规程' } })
    const file = new File(['样例'], '规范.txt', { type: 'text/plain' })
    fireEvent.change(screen.getByLabelText('资料文件'), { target: { files: [file] } })
    expect(screen.getByText(/仅已选文件，尚未入库/)).toBeTruthy()
    expect(extractLibrary).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '开始萃取' }))
    const selected = await screen.findByRole('checkbox', { name: '现场规程' })
    expect((selected as HTMLInputElement).checked).toBe(false)
    expect(await screen.findByText(/条目已完成萃取并回读/)).toBeTruthy()
    expect(screen.getByText('本批已选：无')).toBeTruthy()
    fireEvent.click(selected)
    expect(screen.getByText('本批已选：现场规程')).toBeTruthy()
    expect(await screen.findByText('已保存到本机')).toBeTruthy()
  })
  it('没有正式卡仍可导出核对单，不调用 PDF 保存', async () => {
    vi.mocked(readSessions).mockResolvedValueOnce([preparedSession()])
    const save = vi.spyOn(records, 'downloadText').mockImplementation(() => undefined)
    const pdf = vi.fn()
    vi.stubGlobal('industrialDesktop', { exportPdf: pdf })
    try {
      render(<IndustrialWorkbench />)
      await screen.findByText('已恢复本机批次')
      expect(screen.getByRole('button', { name: /打印整套/ }).hasAttribute('disabled')).toBe(true)
      fireEvent.click(screen.getByRole('button', { name: '导出本批核对单' }))
      await waitFor(() => expect(save).toHaveBeenCalled())
      expect(save.mock.calls[0][0]).toMatch(/核对单\.md$/)
      expect(save.mock.calls[0][1]).toContain('不是正式工艺卡')
      expect(pdf).not.toHaveBeenCalled()
    } finally {
      save.mockRestore()
      vi.unstubAllGlobals()
    }
  })
  it.each([false, true])('确认范围会自动执行，清单事实单独勾选才纳入该件（勾选=%s）', async (confirmed) => {
    const s = preparedSession()
    delete s.flow
    const raw = {
      name: '支架',
      drawingNumber: 'D-1',
      revision: 'A',
      sourceName: '样图.pdf',
      page: 1,
      facts: [{ field: '孔距', value: '18', unit: 'mm', page: 1, location: '尺寸区', excerpt: '孔距 18 mm。' }],
    }
    s.candidates[0] = Object.assign(s.candidates[0], {
      source: '样图.pdf · 第 1 页',
      requiredFields: ['孔距'],
      pendingFacts: { partId: 'p1', drawing: raw },
      factsConfirmed: false,
    })
    vi.mocked(readSessions).mockResolvedValueOnce([s])
    render(<IndustrialWorkbench />)
    const scope = await screen.findByLabelText(/已逐页核对候选/)
    if (confirmed) fireEvent.click(screen.getByLabelText(/已逐条对照本件原图/))
    fireEvent.click(scope)
    fireEvent.click(screen.getByRole('button', { name: '确认范围并执行' }))
    const d = within(await screen.findByRole('dialog'))
    const stored = vi.mocked(saveSession).mock.calls.at(-1)![0]
    expect(stored.sceneRevision).toBe(1)
    if (confirmed) {
      expect(stored.flow?.facts.p1.孔距.value).toBe('18 mm')
      expect(d.getByRole('button', { name: '定位到本件' })).toBeTruthy()
    } else {
      expect(stored.flow?.facts.p1?.孔距).toBeUndefined()
      expect(d.getByLabelText('确认值')).toBeTruthy()
    }
    expect(Object.keys(stored.records)).toEqual([])
  })
  it('首页没有旧网安入口，知识库不可用时显示实际失败', async () => {
    vi.mocked(listLibraries).mockRejectedValueOnce(new Error('引擎离线'))
    render(<IndustrialWorkbench />)
    expect(await screen.findByText(/知识库服务未就绪：引擎离线/)).toBeTruthy()
    expect(screen.queryByText(/渗透测试|漏洞|导入流量/)).toBeNull()
  })
  it('恢复批次后只检索本批所选库，不将普通命中当成可打印卡', async () => {
    vi.mocked(readSessions).mockResolvedValueOnce([preparedSession()])
    render(<IndustrialWorkbench />)
    await waitFor(() => expect(searchLibraryEntries).toHaveBeenCalledWith('active', '支架'))
    expect(screen.getByRole('button', { name: /打印整套/ }).hasAttribute('disabled')).toBe(true)
    expect(screen.queryByRole('button', { name: '生成单件工艺卡' })).toBeNull()
  })
  it('实际保存完整单件后放开整套，取消保存 PDF 不报告成功', async () => {
    const s = preparedSession()
    s.rules = [rule, { ...rule, role: 'format', ruleKey: '样式', quote: '按工序清单检查。' }]
    vi.mocked(readSessions).mockResolvedValueOnce([s])
    const pdf = vi.fn(async () => false)
    vi.stubGlobal('industrialDesktop', { exportPdf: pdf })
    try {
      render(<IndustrialWorkbench />)
      fireEvent.click(await screen.findByRole('button', { name: '生成单件工艺卡' }))
      await waitFor(() => expect(screen.getByRole('button', { name: /打印整套/ }).hasAttribute('disabled')).toBe(false))
      const stored = vi.mocked(saveSession).mock.calls.at(-1)![0]
      expect(Object.values(stored.records)[0].rules[0].documentId).toBe('核准规程')
      cleanup()
      vi.mocked(readSessions).mockResolvedValueOnce([structuredClone(stored)])
      render(<IndustrialWorkbench />)
      expect(await screen.findByRole('button', { name: '打印本卡' })).toBeTruthy()
      expect(screen.queryByRole('button', { name: '生成单件工艺卡' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: /打印整套/ }))
      expect(await screen.findByText('已取消保存 PDF。')).toBeTruthy()
      expect(pdf).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('整批执行、挂起单件与重试幂等；补参自动续跑，只有全套能打印且改版或切库不发布', async () => {
    const s = preparedSession()
    const other = { ...s.candidates[0], id: 'p2', name: '安装座', drawingNumber: 'D-2', requiredFields: ['材料'] }
    s.candidates.push(other)
    s.flow = createWorkflow(s.candidates, s.libraryIds)
    const source2 = { ...entry, id: 'r2', title: '安装座规程' }
    s.rules = [
      rule,
      { ...rule, role: 'format', ruleKey: 'F' },
      ...(['process', 'format'] as const).map((role) => ({
        ...rule,
        partId: 'p2',
        partName: other.name,
        drawingNumber: other.drawingNumber,
        role,
        ruleKey: role === 'process' ? '10' : 'F',
        lookup: other.name,
        sources: [source2],
        entryId: 'r2',
      })),
    ]
    vi.mocked(readSessions).mockResolvedValueOnce([s])
    vi.mocked(listLibraries).mockResolvedValue([
      { id: 'active', name: '现行规程' },
      { id: 'unrelated', name: '其他库' },
    ])
    let changed = false
    vi.mocked(searchLibraryEntries).mockImplementation(async (id, q) =>
      id !== 'active' ? [] : q === '安装座' ? [source2] : [{ ...entry, text: changed ? '已换版的说明' : entry.text }],
    )
    const pdf = vi.fn(async () => {
      expect(document.querySelectorAll('[data-industrial-sheets] article')).toHaveLength(2)
      return true
    })
    vi.stubGlobal('industrialDesktop', { exportPdf: pdf })
    const proto = HTMLDialogElement.prototype
    const originalShow = proto.showModal,
      originalClose = proto.close
    proto.showModal = function () {
      this.open = true
    }
    proto.close = function () {
      this.open = false
    }
    try {
      render(<IndustrialWorkbench />)
      fireEvent.click(await screen.findByRole('button', { name: '一次执行本批' }))
      expect(await screen.findByRole('button', { name: '打印本卡' })).toBeTruthy()
      const bundle = screen.getByRole('button', { name: /打印整套/ })
      expect(bundle.hasAttribute('disabled')).toBe(true)
      const firstId = Object.keys(vi.mocked(saveSession).mock.calls.at(-1)![0].records)[0]
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '稍后处理' }))
      fireEvent.click(screen.getByRole('button', { name: '一次执行本批' }))
      const dialog = within(await screen.findByRole('dialog'))
      expect(Object.keys(vi.mocked(saveSession).mock.calls.at(-1)![0].records)).toEqual([firstId])
      fireEvent.change(dialog.getByLabelText('确认值'), { target: { value: '见标注 A' } })
      fireEvent.change(dialog.getByLabelText('出处'), { target: { value: 'D-2 第 2 页标题栏' } })
      fireEvent.click(dialog.getByRole('button', { name: '保存并复核本件' }))
      await waitFor(() => expect(bundle.hasAttribute('disabled')).toBe(false))
      expect(Object.keys(vi.mocked(saveSession).mock.calls.at(-1)![0].records)).toContain(firstId)
      expect(pdf).toHaveBeenCalledTimes(0)
      fireEvent.click(bundle)
      expect(await screen.findByText('PDF 已写入所选位置。')).toBeTruthy()
      expect(pdf).toHaveBeenCalledTimes(1)
      changed = true
      fireEvent.click(bundle)
      await waitFor(() => expect(screen.getAllByText(/需要重新复核/).length).toBeGreaterThan(0))
      await waitFor(() => expect(bundle.hasAttribute('disabled')).toBe(true))
      fireEvent.click(screen.getByRole('checkbox', { name: '现行规程' }))
      fireEvent.click(screen.getByRole('checkbox', { name: '其他库' }))
      await waitFor(() => expect(screen.queryByRole('button', { name: '打印本卡' })).toBeNull())
      expect(pdf).toHaveBeenCalledTimes(1)
    } finally {
      proto.showModal = originalShow
      proto.close = originalClose
      vi.unstubAllGlobals()
    }
  })
})

describe('工序来源复核', () => {
  it('核对单逐件区分已落盘和等待，区分当前候选与核准引文，列出身份与出处', () => {
    const s = preparedSession()
    const other = {
      ...s.candidates[0],
      id: 'p2',
      name: '安装座',
      drawingNumber: 'D-2',
      drawingRevision: '',
      source: '样图第2页',
    }
    s.candidates.push(other)
    s.flow = createWorkflow(s.candidates, s.libraryIds)
    s.rules = [rule, { ...rule, role: 'format', ruleKey: 'F' }]
    const ev = evaluateCard(s.flow, 'p1', 'assembly', s.rules)
    s.flow = recordArtifact(s.flow, 'p1', 'assembly', s.rules, 'a1', ev.inputKey)
    s.records.a1 = {
      id: 'a1',
      createdAt: '2026-12-10',
      part: s.candidates[0],
      kind: 'assembly',
      inputKey: ev.inputKey,
      facts: {},
      rules: s.rules,
      operationOrder: ['10'],
    }
    const sheet = buildBatchReviewSheet(s, {
      verifiedRules: s.rules,
      lookups: [
        {
          partId: 'p2',
          query: '安装座',
          entries: [
            { ...entry, title: '仅供参考记录' },
            { ...entry, title: '不应串库', libraryId: 'other' },
          ],
          errors: ['部分来源未回读'],
        },
      ],
    })
    for (const expected of [
      '不是正式工艺卡',
      '本机已保存单件制品，待工程审核',
      '等待补录本件事实',
      'D-2',
      '样图第2页',
      '待补字段：图纸修订',
      '仅供参考记录',
      '部分来源未回读',
      '非已核准依据',
      '无已核准引文',
      '第1页',
    ])
      expect(sheet).toContain(expected)
    expect(sheet).not.toContain('不应串库')
    expect(buildBatchReviewSheet(s)).not.toContain('本机已保存单件制品，待工程审核')
  })
  it('不接受未出现在所选条目里的原文或缺少实际图样的要求', () => {
    expect(reviewError(rule, entry)).toBe('')
    expect(reviewError({ ...rule, quote: '不是原文' }, entry)).toContain('逐字')
    expect(reviewError({ ...rule, sketch: { mode: 'required', excerpt: '本项无需附图。' } }, entry)).toContain('图样')
    expect(
      reviewError({ ...rule, time: { mode: 'required', excerpt: '本项无工时定额。', value: '按公式计算' } }, entry),
    ).toContain('核定数值')
  })
  it('工时或图样可另引同库的有版次、有定位的条目，但不能跨库串用', () => {
    const extra = { ...entry, id: 'r2', text: '已核定：不适用。' }
    const changed = {
      ...rule,
      time: {
        mode: 'not_applicable' as const,
        excerpt: extra.text,
        reference: { entryId: 'r2', documentId: '定额表', version: 'B', location: '表3' },
      },
    }
    expect(reviewError(changed, entry, [extra])).toBe('')
    expect(reviewError(changed, entry, [{ ...extra, libraryId: 'other' }])).not.toBe('')
  })
})
