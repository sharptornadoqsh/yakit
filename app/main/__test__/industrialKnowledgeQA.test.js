// @vitest-environment node
import { it, expect, vi } from 'vitest'
import { askKnowledge } from '../handlers/industrialKnowledgeQA'
const row = { libraryId: '7', id: '工序', title: '测试规程', page: 2, text: '测试件应保留图纸编号。' }
const ports = () => ({
  library: vi.fn(async (id) => ({ ID: id, KnowledgeBaseName: '测试库' })),
  keyword: vi.fn(async () => [row]),
  semantic: vi.fn(async () => null),
  chat: vi.fn(async () => ({
    model: '内网测试模型',
    chat: vi.fn(async () =>
      JSON.stringify({ items: [{ answer: '保留图纸编号。', source: 1, quote: '保留图纸编号' }] }),
    ),
  })),
})
it('有来源和模型的回答保留可定位的引文，不给模型工具', async () => {
  const p = ports()
  const r = await askKnowledge({ ids: ['7'], question: '需要什么编号？', useModel: true }, p)
  expect(r).toMatchObject({ mode: 'answer', model: '内网测试模型', sources: [row] })
  expect(r.answer).toContain('「保留图纸编号」')
})
it('一个库都没选、串库或伪造原文时都不以模型答案代替事实', async () => {
  const p = ports()
  await expect(askKnowledge({ ids: [], question: '测试' }, p)).rejects.toThrow('选择')
  p.semantic.mockResolvedValue([{ ...row, libraryId: '8' }])
  await expect(askKnowledge({ ids: ['7'], question: '测试', useModel: true }, p)).rejects.toThrow('非所选库')
  expect(p.chat).not.toHaveBeenCalled()
  p.semantic.mockResolvedValue([row])
  p.chat.mockResolvedValue({
    model: '测试',
    chat: async () => JSON.stringify({ items: [{ source: 1, quote: '错误内容', answer: '虚构' }] }),
  })
  const r = await askKnowledge({ ids: ['7'], question: '测试', useModel: true }, p)
  expect(r.mode).toBe('sources')
  expect(r.answer).not.toContain('虚构')
  expect(p.keyword).not.toHaveBeenCalled()
})
it('无模型或无人授权发送给模型时只展示实际命中；无证据不调用模型', async () => {
  const p = ports()
  expect((await askKnowledge({ ids: ['7'], question: '图号' }, p)).mode).toBe('sources')
  expect(p.chat).not.toHaveBeenCalled()
  p.semantic.mockResolvedValue([])
  expect((await askKnowledge({ ids: ['7'], question: '图号', useModel: true }, p)).sources).toEqual([])
  expect(p.chat).not.toHaveBeenCalled()
})
it('分别记录每个库实际执行的检索路径；空的向量结果不冒充关键词回退', async () => {
  const p = ports()
  p.semantic.mockImplementation(async ({ ID }) => (ID === '8' ? null : []))
  p.keyword.mockResolvedValue([{ ...row, libraryId: '8' }])
  const result = await askKnowledge({ ids: ['7', '8'], question: '编号', useModel: false }, p)
  expect(result.retrieval).toEqual([
    { libraryId: '7', method: 'semantic' },
    { libraryId: '8', method: 'keyword' },
  ])
  expect(result.sources).toEqual([{ ...row, libraryId: '8' }])
  expect(p.keyword.mock.calls.every(([library]) => library.ID === '8')).toBe(true)
  expect(p.chat).not.toHaveBeenCalled()
  p.keyword.mockResolvedValue([])
  expect(await askKnowledge({ ids: ['8'], question: '图号' }, p)).toMatchObject({
    retrieval: [{ libraryId: '8', method: 'keyword' }],
    sources: [],
  })
})
it('语义检索异常保留报错，不转为没有依据的命中或改用关键词', async () => {
  const p = ports()
  p.semantic.mockRejectedValue(new Error('绑定的服务离线'))
  await expect(askKnowledge({ ids: ['7'], question: '编号' }, p)).rejects.toThrow('绑定的服务离线')
  expect(p.keyword).not.toHaveBeenCalled()
  expect(p.chat).not.toHaveBeenCalled()
})
