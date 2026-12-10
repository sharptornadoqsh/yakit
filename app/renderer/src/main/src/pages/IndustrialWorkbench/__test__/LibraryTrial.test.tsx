import React, { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KnowledgeBrowser } from '../KnowledgeViews'
import { askKnowledge } from '../engineAdapter'

vi.mock('../engineAdapter', () => ({
  inspectLibrary: vi.fn(async () => ({ rows: [], total: 0, page: 1 })),
  askKnowledge: vi.fn(),
}))
const rows = [
  { id: 'a', name: '甲库' },
  { id: 'b', name: '乙库' },
]
function Browser() {
  const [id, choose] = useState('a')
  return <KnowledgeBrowser libraries={rows} browseId={id} choose={choose} />
}
function question(value: string) {
  fireEvent.change(screen.getByLabelText('试查问题'), { target: { value } })
}
function search() {
  fireEvent.click(screen.getByRole('button', { name: '检索当前库' }))
}
const result = {
  mode: 'sources' as const,
  answer: '',
  sources: [{ id: 'doc', libraryId: 'a', title: '来料规范', page: 5, text: '保留编号。' }],
  retrieval: [{ libraryId: 'a', method: 'semantic' as const }],
}
beforeEach(() => {
  vi.mocked(askKnowledge).mockReset()
})
afterEach(cleanup)
describe('知识库试查', () => {
  it('不发默认查询，只对当前浏览库取原文，显示后端报告的路径与页码', async () => {
    vi.mocked(askKnowledge).mockResolvedValue(result)
    render(<Browser />)
    fireEvent.click(screen.getByText('试查知识库'))
    expect((screen.getByLabelText('试查问题') as HTMLInputElement).value).toBe('')
    expect(askKnowledge).not.toHaveBeenCalled()
    question('如何核对编号？')
    search()
    await screen.findByText(/本次方式：向量语义检索/)
    expect(screen.getByText('第 5 页')).toBeTruthy()
    expect(screen.getByText('保留编号。')).toBeTruthy()
    expect(askKnowledge).toHaveBeenCalledExactlyOnceWith(['a'], '如何核对编号？', false)
    question('新问题')
    expect(screen.queryByText('保留编号。')).toBeNull()
  })
  it('切库或修改输入时，迟到的旧响应不会显示；未绑定库如实显示关键词和零命中', async () => {
    let oldReply!: (data: typeof result) => void
    let outdated!: (data: typeof result) => void
    vi.mocked(askKnowledge)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            oldReply = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            outdated = resolve
          }),
      )
      .mockResolvedValueOnce({ ...result, sources: [], retrieval: [{ libraryId: 'b', method: 'keyword' }] })
    render(<Browser />)
    fireEvent.click(screen.getByText('试查知识库'))
    question('旧问题')
    search()
    question('甲库问题')
    await act(async () => oldReply(result))
    expect(screen.queryByText('保留编号。')).toBeNull()
    search()
    fireEvent.change(screen.getByRole('combobox', { name: '浏览知识库' }), { target: { value: 'b' } })
    fireEvent.click(screen.getByText('试查知识库'))
    question('乙库问题')
    search()
    await screen.findByText(/本次方式：关键词检索 · 未命中原文/)
    await act(async () => outdated(result))
    expect(screen.queryByText('保留编号。')).toBeNull()
    expect(askKnowledge).toHaveBeenLastCalledWith(['b'], '乙库问题', false)
  })
  it('异常与零命中区分；旧服务未报告方式时不推断向量，拒绝串库条目', async () => {
    vi.mocked(askKnowledge)
      .mockRejectedValueOnce(new Error('服务不可用'))
      .mockResolvedValueOnce({ mode: 'sources', answer: '', sources: [] })
      .mockResolvedValueOnce({ ...result, sources: [{ ...result.sources[0], libraryId: 'b' }] })
    render(<Browser />)
    fireEvent.click(screen.getByText('试查知识库'))
    question('查编号')
    search()
    await screen.findByText(/检索失败：服务不可用/)
    search()
    await screen.findByText(/本次方式：服务未报告 · 未命中原文/)
    search()
    await screen.findByText(/条目不属于当前知识库/)
    expect(screen.queryByText('保留编号。')).toBeNull()
  })
})
