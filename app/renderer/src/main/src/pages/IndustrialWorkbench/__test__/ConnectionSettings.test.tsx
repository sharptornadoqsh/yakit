import React, { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionSettings, type ModelSection } from '../ConnectionSettings'
import * as adapter from '../engineAdapter'

vi.mock('../engineAdapter', () => ({
  getChatSettings: vi.fn(),
  setChatSettings: vi.fn(),
  testChat: vi.fn(),
  getEmbeddingSettings: vi.fn(),
  setEmbeddingSettings: vi.fn(),
  testEmbedding: vi.fn(),
}))
const localChat = { source: 'workbench' as const, baseUrl: 'http://localhost:8000/v1', model: 'chat-a', hasKey: true }
const localVector = {
  mode: 'custom' as const,
  baseUrl: 'http://localhost:8001/v1',
  model: 'vec-a',
  hasKey: true,
  dimension: 64,
  revision: '1',
  profileId: 'index-a',
}
function Panel({ initial = 'chat' }: { initial?: ModelSection }) {
  const [section, select] = useState(initial)
  return <ConnectionSettings section={section} onSectionChange={select} />
}
function change(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } })
}
function button(name: string) {
  return screen.getByRole('button', { name }) as HTMLButtonElement
}
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(adapter.getChatSettings).mockResolvedValue(localChat)
  vi.mocked(adapter.getEmbeddingSettings).mockResolvedValue(localVector)
})
afterEach(cleanup)

describe('工作台模型设置', () => {
  it('两个入口持续可见，切换保留各自草稿；不自动发送请求', async () => {
    render(<Panel />)
    await screen.findByDisplayValue('chat-a')
    change('模型名称', 'chat-draft')
    fireEvent.click(button('嵌入模型（Embedding）'))
    await screen.findByDisplayValue('vec-a')
    expect(screen.queryByDisplayValue('chat-draft')).toBeNull()
    change('向量维度', '77')
    fireEvent.click(button('大语言模型（LLM）'))
    expect(screen.getByDisplayValue('chat-draft')).toBeTruthy()
    fireEvent.click(button('嵌入模型（Embedding）'))
    expect(screen.getByDisplayValue('77')).toBeTruthy()
    expect(button('测试嵌入模型连接').disabled).toBe(true)
    expect(adapter.testEmbedding).not.toHaveBeenCalled()
    expect(adapter.testChat).not.toHaveBeenCalled()
  })
  it('只保存和测试当前大模型，保留同地址密钥；测试失败可重试', async () => {
    vi.mocked(adapter.setChatSettings).mockResolvedValue({ ...localChat, model: 'chat-b' })
    vi.mocked(adapter.testChat)
      .mockRejectedValueOnce(new Error('模型服务无响应'))
      .mockResolvedValueOnce({ model: 'chat-b' })
    render(<Panel />)
    await screen.findByDisplayValue('chat-a')
    change('模型名称', 'chat-b')
    fireEvent.click(button('保存大语言模型配置'))
    await screen.findByText('配置已保存，尚未测试连接。')
    expect(adapter.setChatSettings).toHaveBeenCalledExactlyOnceWith({
      baseUrl: localChat.baseUrl,
      model: 'chat-b',
      useEngine: false,
    })
    fireEvent.click(button('测试大语言模型连接'))
    expect((await screen.findByRole('alert')).textContent).toContain('模型服务无响应')
    fireEvent.click(button('测试大语言模型连接'))
    await screen.findByText('聊天测试通过：chat-b 已返回文本。')
    expect(adapter.setEmbeddingSettings).not.toHaveBeenCalled()
    expect(adapter.testEmbedding).not.toHaveBeenCalled()
  })
  it('嵌入模型更改绑定需明确凭据，保存参数不串用，测试报告真实维度', async () => {
    vi.mocked(adapter.setEmbeddingSettings).mockResolvedValue({ ...localVector, dimension: 96, hasKey: false })
    vi.mocked(adapter.testEmbedding).mockResolvedValue({ model: 'vec-a', dimension: 96 })
    render(<Panel initial="embedding" />)
    await screen.findByDisplayValue('vec-a')
    change('向量维度', '96')
    fireEvent.click(button('保存嵌入模型配置'))
    await screen.findByRole('alert')
    expect(adapter.setEmbeddingSettings).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('checkbox', { name: /不使用密钥/ }))
    fireEvent.click(button('保存嵌入模型配置'))
    await screen.findByText('配置已保存，尚未测试连接。')
    expect(adapter.setEmbeddingSettings).toHaveBeenCalledExactlyOnceWith({
      mode: 'custom',
      baseUrl: localVector.baseUrl,
      model: 'vec-a',
      dimension: 96,
      revision: '1',
      apiKey: null,
    })
    fireEvent.click(button('测试嵌入模型连接'))
    await screen.findByText(/返回 96 维向量/)
    expect(adapter.setChatSettings).not.toHaveBeenCalled()
  })
  it('空配置可直接填写，模型或维度缺失时不提交；引擎管理的嵌入不提供伪测试', async () => {
    vi.mocked(adapter.getEmbeddingSettings).mockResolvedValue({
      ...localVector,
      mode: 'unconfigured',
      model: '',
      baseUrl: '',
      profileId: '',
      hasKey: false,
    })
    vi.mocked(adapter.setEmbeddingSettings).mockResolvedValue({
      ...localVector,
      mode: 'engine',
      model: '',
      baseUrl: '',
      hasKey: false,
    })
    render(<Panel initial="embedding" />)
    await screen.findByLabelText('向量维度')
    expect((screen.getByLabelText('模型名称') as HTMLInputElement).value).toBe('')
    change('服务地址', localVector.baseUrl)
    fireEvent.click(button('保存嵌入模型配置'))
    expect(adapter.setEmbeddingSettings).not.toHaveBeenCalled()
    change('模型名称', 'vec-new')
    change('向量维度', '0')
    fireEvent.click(button('保存嵌入模型配置'))
    expect(adapter.setEmbeddingSettings).not.toHaveBeenCalled()
    change('配置来源', 'engine')
    fireEvent.click(button('保存嵌入模型配置'))
    await screen.findByText('已保存：向量生成由引擎管理。')
    expect(screen.queryByRole('button', { name: '测试嵌入模型连接' })).toBeNull()
    expect(adapter.testEmbedding).not.toHaveBeenCalled()
  })
  it('读取失败不会产生假配置；可单独重读且不重置另一页', async () => {
    vi.mocked(adapter.getChatSettings).mockRejectedValueOnce(new Error('连接中断'))
    render(<Panel />)
    expect((await screen.findByRole('alert')).textContent).toContain('连接中断')
    expect(screen.queryByLabelText('服务地址')).toBeNull()
    fireEvent.click(button('嵌入模型（Embedding）'))
    await screen.findByDisplayValue('vec-a')
    change('模型名称', 'vec-draft')
    fireEvent.click(button('大语言模型（LLM）'))
    fireEvent.click(button('重新读取配置'))
    await screen.findByDisplayValue('chat-a')
    fireEvent.click(button('嵌入模型（Embedding）'))
    await waitFor(() => expect(screen.getByDisplayValue('vec-draft')).toBeTruthy())
  })
  it('明确跟随引擎但当前没有可用大模型时保留所选来源，不声称已连接', async () => {
    const offline = { source: 'none' as const, model: '', baseUrl: '', hasKey: false, useEngine: true }
    vi.mocked(adapter.setChatSettings).mockResolvedValue(offline)
    const first = render(<Panel />)
    await screen.findByDisplayValue('chat-a')
    change('配置来源', 'engine')
    fireEvent.click(button('保存大语言模型配置'))
    await screen.findByText(/暂未找到可用的引擎大语言模型/)
    expect((screen.getByLabelText('配置来源') as HTMLSelectElement).value).toBe('engine')
    expect(button('测试大语言模型连接').disabled).toBe(true)
    expect(adapter.testChat).not.toHaveBeenCalled()
    first.unmount()
    vi.mocked(adapter.getChatSettings).mockResolvedValue(offline)
    render(<Panel />)
    expect(await screen.findByLabelText('配置来源')).toHaveValue('engine')
    expect(screen.queryByLabelText('服务地址')).toBeNull()
    expect(button('测试大语言模型连接').disabled).toBe(true)
    expect(adapter.testChat).not.toHaveBeenCalled()
  })
})
