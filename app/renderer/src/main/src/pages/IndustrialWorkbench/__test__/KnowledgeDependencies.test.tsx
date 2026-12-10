import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import KnowledgeDependencies from '../KnowledgeDependencies'
import * as adapter from '../engineAdapter'

vi.mock('../engineAdapter', () => ({
  listKnowledgeDependencies: vi.fn(),
  installKnowledgeDependency: vi.fn(),
  startLocalEmbedding: vi.fn(),
}))
const row = {
  name: 'llama-server',
  label: '本机模型运行器',
  group: 'embedding' as const,
  supported: true,
  ready: false,
  status: 'missing' as const,
}
afterEach(cleanup)
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(adapter.listKnowledgeDependencies).mockResolvedValue([row])
})
describe('知识依赖面板', () => {
  it('默认不主动操作，只有明确二次确认才发起指定安装，完成后展示核验值', async () => {
    vi.mocked(adapter.installKnowledgeDependency).mockResolvedValue({ ...row, status: 'ready', ready: true })
    render(<KnowledgeDependencies />)
    expect(adapter.listKnowledgeDependencies).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('知识库依赖与本机模型'))
    const install = await screen.findByText('安装 本机模型运行器')
    fireEvent.click(install)
    expect(adapter.installKnowledgeDependency).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('取消'))
    expect(adapter.installKnowledgeDependency).not.toHaveBeenCalled()
    fireEvent.click(install)
    fireEvent.click(screen.getByText('确认下载并安装'))
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('重新核对为就绪'))
    expect(adapter.installKnowledgeDependency).toHaveBeenCalledExactlyOnceWith('llama-server')
    expect(adapter.startLocalEmbedding).not.toHaveBeenCalled()
  })
  it('启动需单独确认；返回未就绪时不显示实测成功或设置已保存', async () => {
    vi.mocked(adapter.startLocalEmbedding).mockResolvedValue({
      ready: false,
      baseUrl: 'http://127.0.0.1:11435/v1',
      model: '',
      dimension: 0,
      notice: '端点尚未响应',
    })
    render(<KnowledgeDependencies />)
    fireEvent.click(screen.getByText('知识库依赖与本机模型'))
    await screen.findByText('安装 本机模型运行器')
    fireEvent.click(screen.getByText('验证或启动本机 Qwen3'))
    expect(adapter.startLocalEmbedding).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('确认验证或启动'))
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('端点尚未响应'))
    expect(screen.queryByText('真实向量响应')).toBeNull()
  })
})
