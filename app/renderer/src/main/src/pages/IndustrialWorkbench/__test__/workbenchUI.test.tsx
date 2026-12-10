import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWorkflow, evaluateCard, recordArtifact } from '../cardWorkflow'
import type { WorkSession } from '../sessionData'
import type * as SessionData from '../sessionData'
import { readSessions, saveSession } from '../sessionData'
import { listLibraries, searchLibraryEntries, extractLibrary } from '../engineAdapter'
import * as engine from '../engineAdapter'
import type { JobView } from '../industrialServices'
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
vi.mock('../engineAdapter', () => ({
  listLibraries: vi.fn(),
  searchLibraryEntries: vi.fn(),
  extractLibrary: vi.fn(),
  listExtractionJobs: vi.fn(async () => []),
  onExtractionJob: vi.fn(() => () => undefined),
  pauseExtractionJob: vi.fn(),
  retryExtractionJob: vi.fn(),
  inspectLibrary: vi.fn(async () => ({ rows: [], total: 0, page: 1, pageSize: 20 })),
  askKnowledge: vi.fn(),
  getEmbeddingSettings: vi.fn(),
  setEmbeddingSettings: vi.fn(),
  testEmbedding: vi.fn(),
  openModelSettings: vi.fn(async () => {}),
  activeModelName: vi.fn(async () => '工控测试主模型'),
  importLibraryPackage: vi.fn(),
  exportLibraryPackage: vi.fn(),
}))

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
  it('原生输入栏显示引擎配置的模型；回车提交、换行和中文组词不误发', async () => {
    vi.mocked(readSessions).mockResolvedValueOnce([preparedSession()])
    vi.mocked(engine.askKnowledge).mockResolvedValueOnce({ mode: 'sources', answer: '测试原文', sources: [entry] })
    render(<IndustrialWorkbench />)
    await screen.findByText('已恢复本机批次')
    const input = screen.getByRole('textbox', { name: '工艺消息' })
    expect(await screen.findByText('工控测试主模型')).toBeTruthy()
    expect(input.closest('[data-ai-input-card]')?.querySelector('[data-ai-input-footer]')).toBeTruthy()
    fireEvent.change(input, { target: { value: '核对材料' } })
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    expect(engine.askKnowledge).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(engine.askKnowledge).toHaveBeenCalledWith(['active'], '核对材料', false))
  })
  it('会话历史按图纸和消息检索，不切换或修改当前批次', async () => {
    const a = preparedSession()
    const b = {
      ...preparedSession(),
      id: 's2',
      drawings: [],
      messages: [
        { id: 'm2', at: '2026-12-10', role: 'user' as const, mode: 'question' as const, text: '焊接材料核对' },
      ],
    }
    vi.mocked(readSessions).mockResolvedValueOnce([a, b])
    render(<IndustrialWorkbench />)
    await screen.findByText('已恢复本机批次')
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索会话历史' }), { target: { value: '焊接' } })
    expect(screen.getByRole('button', { name: '焊接材料核对' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '样图.pdf' })).toBeNull()
    expect(saveSession).not.toHaveBeenCalled()
  })
  it('工艺对话仅查本批选库，保留可核对原文及来源；重新打开仍可回看', async () => {
    const s = preparedSession()
    vi.mocked(readSessions).mockResolvedValueOnce([s])
    vi.mocked(engine.askKnowledge).mockResolvedValueOnce({
      mode: 'sources',
      answer: '',
      notice: '当前没有可用的聊天模型',
      sources: [entry],
    })
    render(<IndustrialWorkbench />)
    await screen.findByText('已恢复本机批次')
    fireEvent.change(screen.getByRole('textbox', { name: '工艺消息' }), { target: { value: '核对本件范围依据' } })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    const log = within(screen.getByRole('log', { name: '本批对话' }))
    expect(await log.findByText(/当前没有可用的聊天模型/)).toBeTruthy()
    expect(engine.askKnowledge).toHaveBeenCalledWith(['active'], '核对本件范围依据', false)
    expect(log.getByText(/第 1 页/)).toBeTruthy()
    const saved = vi.mocked(saveSession).mock.calls.at(-1)![0]
    expect(saved.messages?.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(saved.messages?.[1].sources?.[0].id).toBe('r1')
    cleanup()
    vi.mocked(readSessions).mockResolvedValueOnce([structuredClone(saved)])
    render(<IndustrialWorkbench />)
    expect(await screen.findByText(/当前没有可用的聊天模型/)).toBeTruthy()
    expect(engine.askKnowledge).toHaveBeenCalledTimes(1)
  })
  it('主动勾选模型才请求生成；答复混入未选库引用则不展示模型表述', async () => {
    vi.mocked(readSessions).mockResolvedValueOnce([preparedSession()])
    vi.mocked(engine.askKnowledge).mockResolvedValueOnce({
      mode: 'answer',
      answer: '未核对的工程结论',
      sources: [entry, { ...entry, libraryId: 'outside' }],
      model: '测试模型',
    })
    render(<IndustrialWorkbench />)
    await screen.findByText('已恢复本机批次')
    fireEvent.click(screen.getByRole('checkbox', { name: '使用大模型回答' }))
    fireEvent.change(screen.getByRole('textbox', { name: '工艺消息' }), { target: { value: '图号有什么要求？' } })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await screen.findByText(/未生成模型回答/)
    expect(engine.askKnowledge).toHaveBeenCalledWith(['active'], '图号有什么要求？', true)
    expect(screen.queryByText('未核对的工程结论')).toBeNull()
    expect(vi.mocked(saveSession).mock.calls.at(-1)![0].messages?.at(-1)?.sources).toHaveLength(1)
  })
  it('对话中配置大模型保留问题草稿，知识库入口直接配置嵌入且不丢待导入文件', async () => {
    vi.mocked(listLibraries).mockResolvedValueOnce([])
    vi.mocked(engine.getEmbeddingSettings).mockResolvedValue({
      mode: 'unconfigured',
      baseUrl: '',
      model: '',
      dimension: 0,
      revision: '',
      hasKey: false,
      profileId: '',
    })
    render(<IndustrialWorkbench />)
    await screen.findByText('尚未建立批次')
    const draft = screen.getByRole('textbox', { name: '工艺消息' }) as HTMLTextAreaElement
    fireEvent.change(draft, { target: { value: '待确认的图号' } })
    fireEvent.click(screen.getByRole('button', { name: '配置大模型' }))
    expect(engine.openModelSettings).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(draft.value).toBe('待确认的图号')
    fireEvent.click(screen.getByRole('button', { name: '打开资料导入与萃取' }))
    const file = new File(['本地资料'], '本批资料.txt')
    const input = screen.getByLabelText('资料文件') as HTMLInputElement
    fireEvent.change(input, { target: { files: [file] } })
    fireEvent.click(screen.getByRole('button', { name: '设置检索模型' }))
    const dialog = within(await screen.findByRole('dialog', { name: '知识库检索模型' }))
    expect(await dialog.findByText('嵌入模型（Embedding）')).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: '关闭模型配置' }))
    expect((screen.getByLabelText('资料文件') as HTMLInputElement).files?.[0]).toBe(file)
    expect(engine.testEmbedding).not.toHaveBeenCalled()
  })
  it('新批次默认沿用工控制卡场景，执行模式的人工复核选择写入本批', async () => {
    render(<IndustrialWorkbench />)
    await screen.findByText('尚未建立批次')
    expect(screen.getByRole('button', { name: '场景 · 工控' })).toBeTruthy()
    fireEvent.change(screen.getByRole('combobox', { name: '发送方式' }), { target: { value: 'workflow' } })
    fireEvent.change(screen.getByRole('combobox', { name: '工艺引用复核方式' }), { target: { value: 'manual' } })
    await waitFor(() =>
      expect(saveSession).toHaveBeenCalledWith(
        expect.objectContaining({ scene: 'drawing-cards', reuseReviewed: false }),
      ),
    )
    expect(engine.askKnowledge).not.toHaveBeenCalled()
  })
  it('知识库浏览分别查询实体和向量，切换浏览库不改变本批知识引用', async () => {
    vi.mocked(readSessions).mockResolvedValueOnce([preparedSession()])
    vi.mocked(listLibraries).mockResolvedValueOnce([
      { id: 'active', name: '现行规程' },
      { id: 'another', name: '样例资料' },
    ])
    vi.mocked(engine.inspectLibrary).mockImplementation(async (id, tab, page = 1) => ({
      pageSize: 20,
      page,
      total: 1,
      rows: [{ id: tab + '1', title: id + ' · ' + tab, text: '原始摘要' }],
    }))
    render(<IndustrialWorkbench />)
    await screen.findByText('已恢复本机批次')
    fireEvent.click(screen.getByRole('button', { name: '知识库管理' }))
    fireEvent.change(screen.getByLabelText('浏览知识库'), { target: { value: 'another' } })
    fireEvent.click(screen.getByRole('button', { name: '实体' }))
    expect(await screen.findByText('another · entities')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '向量摘要' }))
    expect(await screen.findByText('another · vectors')).toBeTruthy()
    expect(screen.getByText('本批已选：现行规程')).toBeTruthy()
  })
  it('萃取历史展示中断检查点，普通重试与必须重建分别处理', async () => {
    const j: JobView = {
      id: 'J1',
      name: '演练库',
      configVersion: 'cfg1',
      status: 'interrupted',
      stage: 'checking_source',
      updatedAt: '2026-12-10T01:01:00Z',
      createdAt: '2026-12-10T01:00:00Z',
      currentFileIndex: 1,
      totalFiles: 2,
      verifiedFiles: 1,
      cancelRequested: false,
      lastError: '进程中断',
      files: [],
      events: [{ at: '2026-12-10T01:00:01Z', stage: 'verifying', message: '首个文件已回读' }],
    }
    vi.mocked(engine.listExtractionJobs).mockResolvedValue([j])
    let notify: (job: JobView) => void = () => undefined
    vi.mocked(engine.onExtractionJob).mockImplementation((fn) => {
      notify = fn
      return () => {}
    })
    render(<IndustrialWorkbench />)
    await screen.findByText('尚未建立批次')
    fireEvent.click(screen.getByRole('button', { name: '萃取历史' }))
    const main = within(screen.getByRole('main'))
    expect(await main.findByText('上次运行中断')).toBeTruthy()
    fireEvent.click(main.getByRole('button', { name: '核对检查点并继续' }))
    await waitFor(() => expect(engine.retryExtractionJob).toHaveBeenCalledWith('J1'))
    const changed: JobView = { ...j, status: 'needs_rebuild', lastError: '检查点不一致' }
    await act(async () => {
      notify(changed)
    })
    expect(main.getByText('需新建任务')).toBeTruthy()
    expect(main.queryByRole('button', { name: '核对检查点并继续' })).toBeNull()
    expect(main.getByRole('button', { name: '新建萃取任务' })).toBeTruthy()
  })
  it('模型页只读取配置，未显式测试不会发探测，不把凭据写入会话', async () => {
    vi.mocked(engine.getEmbeddingSettings).mockResolvedValue({
      mode: 'custom',
      baseUrl: 'http://127.0.0.1:18000/v1',
      model: 'local',
      dimension: 64,
      revision: 'v1',
      hasKey: true,
      profileId: 'cfg1',
    })
    vi.mocked(engine.testEmbedding).mockResolvedValue({ model: 'local', dimension: 64 })
    render(<IndustrialWorkbench />)
    await screen.findByText('尚未建立批次')
    fireEvent.click(screen.getByRole('button', { name: '知识库管理' }))
    fireEvent.click(screen.getByRole('button', { name: '配置嵌入模型' }))
    await screen.findByDisplayValue('local')
    expect(engine.testEmbedding).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '测试嵌入模型连接' }))
    expect(await screen.findByText(/返回 64 维向量/)).toBeTruthy()
    expect(saveSession).not.toHaveBeenCalled()
  })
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
      fireEvent.click(screen.getByRole('button', { name: '@现行规程' }))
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
