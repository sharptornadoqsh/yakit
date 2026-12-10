import { describe, expect, it } from 'vitest'
import type { PartSpec } from '../cardWorkflow'
import {
  allowedCardKinds,
  applyScenario,
  convertLength,
  defaultScenario,
  importScenario,
  listScenarios,
  lookupDrawings,
  parseScenario,
} from '../scenarioCatalog'

const definition = {
  ...defaultScenario,
  id: 'factory-test',
  title: '车间测试',
  components: [
    { name: '*', cards: { machining: { fields: ['来源批次'], ruleKeys: ['通用规范'] } } },
    { name: '试验组件', cards: { assembly: { fields: ['部件编号'], ruleKeys: ['装配复核'] } } },
  ],
}
const part: PartSpec = {
  id: 'P1',
  name: '试验组件',
  drawingNumber: 'ZZ-1',
  drawingRevision: '一',
  source: '图册/1',
  cardKinds: ['assembly'],
  requiredFields: [],
  requiredFieldsByCard: { assembly: ['图面核对'] },
  requiredRuleKeys: { assembly: ['卡片规范'] },
}
function memory() {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
  }
}

describe('声明式工控场景', () => {
  it('精确部件优先于通配，不符合的卡型停在范围确认', () => {
    const s = parseScenario(definition)
    expect(allowedCardKinds(s, '试验组件')).toEqual(['assembly'])
    expect(allowedCardKinds(s, '其他件')).toEqual(['machining'])
    expect(allowedCardKinds(defaultScenario, '未知件')).toEqual(['machining', 'assembly'])
    expect(() => applyScenario(s, { ...part, cardKinds: ['machining'] })).toThrow('卡型')
    const result = applyScenario(s, part)
    expect(result.requiredFieldsByCard?.assembly).toEqual(['图面核对', '部件编号'])
    expect(result.requiredRuleKeys?.assembly).toEqual(['卡片规范', '装配复核'])
    s.components[1].cards.assembly!.fields.push('变更')
    expect(result.requiredFieldsByCard?.assembly).not.toContain('变更')
    expect(part.requiredRuleKeys?.assembly).toEqual(['卡片规范'])
  })
  it('配置可跨存储导入；重复导入幂等，修订不可倒退或覆盖内置场景', () => {
    const left = memory(),
      right = memory()
    const saved = importScenario(JSON.stringify(definition), left)
    expect(importScenario(JSON.stringify(saved), right)).toEqual(saved)
    importScenario(JSON.stringify(definition), left)
    expect(listScenarios(left)).toHaveLength(2)
    expect(() => importScenario(JSON.stringify({ ...definition, title: '冲突' }), left)).toThrow('修订')
    expect(importScenario(JSON.stringify({ ...definition, title: '新版', revision: 2 }), left).revision).toBe(2)
    expect(() => importScenario(JSON.stringify(definition), left)).toThrow('修订')
    expect(() => importScenario(JSON.stringify(defaultScenario), left)).toThrow('默认场景')
  })
  it('不执行未知指令，拒绝重复项、无效版本和空配置', () => {
    for (const item of [
      { ...definition, schemaVersion: 2 },
      { ...definition, revision: 0 },
      { ...definition, components: [] },
      { ...definition, components: [definition.components[0], definition.components[0]] },
      { ...definition, tools: [{ id: 'cmd', type: 'script', title: '脚本' }] },
      { ...definition, tools: [{ ...defaultScenario.tools[0], url: 'https://invalid.test' }] },
      {
        ...definition,
        components: [{ name: '试件', cards: { assembly: { fields: ['类型', '类型'], ruleKeys: [] } } }],
      },
    ])
      expect(() => parseScenario(item)).toThrow()
  })
  it('离线单位换算与多匹配查图不会写入业务事实', () => {
    expect(convertLength('1', 'in', 'mm')).toBe(25.4)
    expect(convertLength('1000', 'μm', 'mm')).toBe(1)
    expect(convertLength('.5', 'm', 'cm')).toBe(50)
    for (const text of ['1mm', 'NaN', '1e1000', '-1', '']) expect(() => convertLength(text, 'mm', 'cm')).toThrow()
    expect(lookupDrawings([part, { ...part, id: 'P2', drawingNumber: 'ZZ-2' }], '试验')).toHaveLength(2)
    expect(lookupDrawings([part], 'zz-1')).toEqual([part])
    expect(lookupDrawings([part], '')).toEqual([])
  })
})
