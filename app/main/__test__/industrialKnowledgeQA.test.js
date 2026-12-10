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
