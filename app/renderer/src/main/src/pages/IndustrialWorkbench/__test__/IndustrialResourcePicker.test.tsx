import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import IndustrialResourcePicker, { type ResourceTab } from '../IndustrialResourcePicker'
import { defaultScenario, importScenario } from '../scenarioCatalog'
import { freshSession, newCandidate } from '../sessionData'

beforeEach(() => {
  const catalog = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => catalog.get(k) ?? null,
    setItem: (k: string, v: string) => catalog.set(k, v),
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function setup(firstTab: ResourceTab = 'scene', scene = defaultScenario.id, noLibrary = false) {
  const callbacks = {
    pickScene: vi.fn(),
    toggleLibrary: vi.fn(),
    pickFiles: vi.fn(),
    openKnowledge: vi.fn(),
    close: vi.fn(),
  }
  const session = {
    ...freshSession(),
    scene,
    libraryIds: ['7'],
    drawings: [{ name: '底座.pdf', result: '识别到工件' }],
    candidates: [{ ...newCandidate(), name: '底座', drawingNumber: 'BT-31', source: '第3页' }],
  }
  function Demo() {
    const [tab, onTab] = useState(firstTab)
    return (
      <IndustrialResourcePicker
        tab={tab}
        onTab={onTab}
        session={session}
        libraries={
          noLibrary
            ? []
            : [
                { id: '7', name: '材料规范' },
                { id: '8', name: '工时表' },
              ]
        }
        disabled={false}
        {...callbacks}
      />
    )
  }
  render(<Demo />)
  return callbacks
}
const switchTo = (label: string) => fireEvent.click(screen.getByRole('tab', { name: label }))
const search = (q: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value: q } })

it('默认只列本机场景，显式导入才可搜索和选择；回传真实场景标识', () => {
  const callbacks = setup()
  expect(screen.getByText('全部场景').textContent).toMatch(/1$/)
  expect(screen.getByRole('tab', { name: '场景' })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('searchbox')).toHaveFocus()
  fireEvent.click(screen.getByRole('button', { name: /图纸核对与工艺制卡/ }))
  expect(callbacks.pickScene).toHaveBeenCalledWith(defaultScenario.id)
  expect(callbacks.close).toHaveBeenCalledOnce()
  cleanup()
  importScenario(JSON.stringify({ ...defaultScenario, id: 'fixture', title: '油泵检修' }))
  const imported = setup()
  search('油泵')
  expect(screen.queryByText('图纸核对与工艺制卡')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /油泵检修/ }))
  expect(imported.pickScene).toHaveBeenCalledWith('fixture')
})

it('知识库按实际清单过滤并与本批勾选同步，文件可查看识别结果或调起选择', () => {
  const callbacks = setup('library')
  expect(screen.getByRole('checkbox', { name: '材料规范' })).toBeChecked()
  search('工时')
  expect(screen.queryByRole('checkbox', { name: '材料规范' })).toBeNull()
  fireEvent.click(screen.getByRole('checkbox', { name: '工时表' }))
  expect(callbacks.toggleLibrary).toHaveBeenCalledWith('8')
  expect(callbacks.close).not.toHaveBeenCalled()
  search('')
  switchTo('文件系统')
  fireEvent.click(screen.getByText('底座.pdf'))
  expect(screen.getByText('识别到工件')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '选择本批图纸文件' }))
  expect(callbacks.pickFiles).toHaveBeenCalledOnce()
})
it('技能仅显示有配置的规则；工具可直接执行换算和本批图号查询', () => {
  setup('skills')
  expect(screen.getByText('当前场景没有单独配置的部件技能。')).toBeVisible()
  switchTo('工具')
  fireEvent.click(screen.getByText('长度换算', { selector: 'summary' }))
  fireEvent.change(screen.getByLabelText('数值'), { target: { value: '2' } })
  expect(screen.getByText('50.8 mm')).toBeVisible()
  fireEvent.click(screen.getByText('查本套图号', { selector: 'summary' }))
  fireEvent.change(screen.getByLabelText('图号或图名'), { target: { value: '31' } })
  expect(screen.getByText('BT-31 · 底座 · 第3页')).toBeVisible()
  cleanup()
  importScenario(
    JSON.stringify({
      ...defaultScenario,
      id: 'parts',
      title: '加工场景',
      components: [{ name: '底座', cards: { machining: { fields: ['孔径'], ruleKeys: ['基准核对'] } } }],
    }),
  )
  setup('skills', 'parts')
  search('孔径')
  fireEvent.click(screen.getByText('底座 · 机加卡'))
  expect(screen.getByText(/必填字段：孔径；必需规则：基准核对/)).toBeVisible()
})
it('空库入口及键盘关闭可操作，标签可以通过方向键切换', () => {
  const callbacks = setup('library', '', true)
  fireEvent.click(screen.getByRole('button', { name: '打开资料导入' }))
  expect(callbacks.openKnowledge).toHaveBeenCalledOnce()
  fireEvent.keyDown(screen.getByRole('tab', { name: '知识库' }), { key: 'ArrowRight' })
  expect(screen.getByRole('tab', { name: '工具' })).toHaveAttribute('aria-selected', 'true')
  fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' })
  expect(callbacks.close).toHaveBeenCalledTimes(2)
})
