import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ScenarioTools from '../ScenarioTools'
import { listScenarios } from '../scenarioCatalog'

const parts = [{ name: '联接板', drawingNumber: 'BT-31', source: '图册/3' }]
beforeEach(() => {
  const catalog = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => catalog.get(key) ?? null,
    setItem: (key: string, value: string) => catalog.set(key, value),
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
describe('工作台场景工具', () => {
  it('能按数值换算、按图号筛选，锁定清单后仍能查阅', () => {
    render(<ScenarioTools sceneId="drawing-cards" locked parts={parts} onSelect={vi.fn()} />)
    expect((screen.getByLabelText('工控场景') as HTMLSelectElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('数值'), { target: { value: '2' } })
    expect(screen.getByText('50.8 mm')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('图号或图名'), { target: { value: 'bt-31' } })
    expect(screen.getByText('BT-31 · 联接板 · 图册/3')).toBeTruthy()
  })
  it('从当前配置编辑副本并在本机存储；无效 JSON 不变更场景', () => {
    const select = vi.fn()
    render(<ScenarioTools sceneId="drawing-cards" locked={false} parts={parts} onSelect={select} />)
    fireEvent.click(screen.getByText('编辑配置副本'))
    const editor = screen.getByLabelText('场景 JSON')
    const draft = (editor as HTMLTextAreaElement).value
    fireEvent.change(editor, { target: { value: '{broken' } })
    fireEvent.click(screen.getByText('校验并保存'))
    expect(select).not.toHaveBeenCalled()
    fireEvent.change(editor, { target: { value: draft } })
    fireEvent.click(screen.getByText('校验并保存'))
    expect(select).toHaveBeenCalledWith('workshop-cards')
    expect(listScenarios().find((s) => s.id === 'workshop-cards')?.tools).toHaveLength(2)
  })
})
