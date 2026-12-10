import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import { ConnectionSettings } from '../ConnectionSettings'
import * as adapter from '../engineAdapter'
vi.mock('../engineAdapter', () => ({
  getEmbeddingSettings: vi.fn(),
  setEmbeddingSettings: vi.fn(),
  testEmbedding: vi.fn(),
}))
const saved = {
  mode: 'custom' as const,
  baseUrl: 'http://127.0.0.1:8001/v1',
  model: 'vector',
  dimension: 4,
  revision: '',
  hasKey: true,
  profileId: 'a',
}
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(adapter.getEmbeddingSettings).mockResolvedValue(saved)
})
afterEach(cleanup)
it('修改绑定不沿用密钥，明确保存后可测试已保存的向量维度', async () => {
  render(<ConnectionSettings />)
  await screen.findByDisplayValue('vector')
  fireEvent.change(screen.getByLabelText('模型名称'), { target: { value: 'vector-v2' } })
  fireEvent.click(screen.getByRole('button', { name: '保存嵌入模型配置' }))
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(adapter.setEmbeddingSettings).not.toHaveBeenCalled()
  vi.mocked(adapter.setEmbeddingSettings).mockResolvedValue({ ...saved, model: 'vector-v2', hasKey: false })
  fireEvent.click(screen.getByLabelText('不使用密钥'))
  fireEvent.click(screen.getByRole('button', { name: '保存嵌入模型配置' }))
  expect(await screen.findByText('嵌入配置已保存。')).toBeTruthy()
  expect(adapter.setEmbeddingSettings).toHaveBeenCalledWith(
    expect.objectContaining({ apiKey: null, model: 'vector-v2' }),
  )
  vi.mocked(adapter.testEmbedding).mockResolvedValue({ model: 'vector-v2', dimension: 4 })
  fireEvent.click(screen.getByRole('button', { name: '测试嵌入模型连接' }))
  await screen.findByText(/返回 4 维/)
})
it('读取失败可重试；引擎管理配置不显示单独探测按钮', async () => {
  vi.mocked(adapter.getEmbeddingSettings)
    .mockRejectedValueOnce(Error('服务离线'))
    .mockResolvedValue({ ...saved, mode: 'engine' })
  render(<ConnectionSettings />)
  fireEvent.click(await screen.findByRole('button', { name: '重新读取配置' }))
  await waitFor(() => expect(screen.getByLabelText('配置来源')).toBeTruthy())
  expect(screen.queryByRole('button', { name: '测试嵌入模型连接' })).toBeNull()
  expect(adapter.testEmbedding).not.toHaveBeenCalled()
})
