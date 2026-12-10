import type { CardKind, PartSpec } from './cardWorkflow'

export type LengthUnit = 'μm' | 'mm' | 'cm' | 'm' | 'in'
type LocalTool =
  | { id: string; title: string; type: 'drawing-lookup' }
  | { id: string; title: string; type: 'length'; from: LengthUnit; to: LengthUnit }
interface CardProfile {
  fields: string[]
  ruleKeys: string[]
}
export interface IndustrialScenario {
  schemaVersion: 1
  id: string
  revision: number
  title: string
  components: { name: string; cards: Partial<Record<CardKind, CardProfile>> }[]
  tools: LocalTool[]
}
type CatalogStorage = Pick<Storage, 'getItem' | 'setItem'>
const storageKey = 'new-memfit.scenarios.v1'
const kinds: CardKind[] = ['machining', 'assembly']
const millimetres: Record<LengthUnit, number> = { μm: 0.001, mm: 1, cm: 10, m: 1000, in: 25.4 }
export const defaultScenario: IndustrialScenario = {
  schemaVersion: 1,
  id: 'drawing-cards',
  revision: 1,
  title: '整套图纸制工艺卡',
  components: [
    { name: '*', cards: { machining: { fields: [], ruleKeys: [] }, assembly: { fields: [], ruleKeys: [] } } },
  ],
  tools: [
    { id: 'length', title: '长度换算', type: 'length', from: 'in', to: 'mm' },
    { id: 'lookup', title: '查本套图号', type: 'drawing-lookup' },
  ],
}

function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (
    !value ||
    Array.isArray(value) ||
    typeof value !== 'object' ||
    Object.keys(value).some((key) => !keys.includes(key))
  )
    throw new Error('场景配置含未支持的字段或操作。')
  return value as Record<string, unknown>
}
function string(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 100) throw new Error('名称或标识为空或过长。')
  return value.trim()
}
function list(value: unknown, limit: number): unknown[] {
  if (!Array.isArray(value) || value.length > limit) throw new Error('场景清单类型或数量不正确。')
  return value
}
function unique(values: string[]) {
  if (new Set(values).size !== values.length) throw new Error('名称或标识重复。')
  return values
}
function unit(value: unknown): LengthUnit {
  if (typeof value !== 'string' || !Object.prototype.hasOwnProperty.call(millimetres, value))
    throw new Error('不支持此长度单位。')
  return value as LengthUnit
}
export function parseScenario(input: unknown): IndustrialScenario {
  const obj = object(input, ['schemaVersion', 'id', 'revision', 'title', 'components', 'tools'])
  if (
    obj.schemaVersion !== 1 ||
    typeof obj.revision !== 'number' ||
    !Number.isSafeInteger(obj.revision) ||
    obj.revision < 1
  ) {
    throw new Error('仅支持版本 1 的场景格式，修订号须为正整数。')
  }
  const id = string(obj.id)
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) throw new Error('场景标识只接受小写字母、数字、短线和下划线。')
  const components = list(obj.components, 100).map((item) => {
    const component = object(item, ['name', 'cards'])
    const source = object(component.cards, kinds)
    const cards: IndustrialScenario['components'][number]['cards'] = {}
    for (const kind of kinds) {
      if (!(kind in source)) continue
      const item = object(source[kind], ['fields', 'ruleKeys'])
      cards[kind] = {
        fields: unique(list(item.fields, 50).map(string)),
        ruleKeys: unique(list(item.ruleKeys, 50).map(string)),
      }
    }
    if (!Object.keys(cards).length) throw new Error('每种组件至少声明一种卡型。')
    return { name: string(component.name), cards }
  })
  if (!components.length) throw new Error('场景至少需要一种组件配置。')
  unique(components.map((c) => c.name))
  const tools = list(obj.tools, 20).map((item): LocalTool => {
    const type = item && typeof item === 'object' && 'type' in item && item.type
    if (type !== 'length' && type !== 'drawing-lookup') throw new Error('只支持离线长度换算和图纸检索工具。')
    const spec = object(item, type === 'length' ? ['id', 'title', 'type', 'from', 'to'] : ['id', 'title', 'type'])
    const base = { id: string(spec.id), title: string(spec.title) }
    return type === 'length' ? { ...base, type, from: unit(spec.from), to: unit(spec.to) } : { ...base, type }
  })
  unique(tools.map((t) => t.id))
  return { schemaVersion: 1, id, revision: obj.revision, title: string(obj.title), components, tools }
}

export function listScenarios(storage: CatalogStorage = localStorage): IndustrialScenario[] {
  const raw = storage.getItem(storageKey)
  if (!raw) return [defaultScenario]
  const saved = list(JSON.parse(raw), 64).map(parseScenario)
  unique([defaultScenario.id, ...saved.map((s) => s.id)])
  return [defaultScenario, ...saved]
}

export function getScenario(id: string): IndustrialScenario {
  if (!id || id === defaultScenario.id) return defaultScenario
  try {
    const found = listScenarios().find((s) => s.id === id)
    if (found) return found
  } catch {
    /* Keep saved sessions readable without applying a different scene. */
  }
  return { schemaVersion: 1, id, revision: 0, title: '场景配置缺失', components: [], tools: [] }
}

export function importScenario(raw: string, storage: CatalogStorage = localStorage): IndustrialScenario {
  if (raw.length > 256 * 1024) throw new Error('场景文件过大。')
  const next = parseScenario(JSON.parse(raw))
  if (next.id === defaultScenario.id) throw new Error('保留默认场景；另存时请更换标识。')
  const custom = listScenarios(storage).filter((s) => s.id !== defaultScenario.id)
  const previous = custom.find((s) => s.id === next.id)
  if (previous) {
    if (JSON.stringify(previous) === JSON.stringify(next)) return previous
    if (previous.revision >= next.revision) throw new Error('同标识的变更必须提高修订号。')
  } else if (custom.length >= 64) throw new Error('已达到本机自定义场景数量上限。')
  storage.setItem(storageKey, JSON.stringify([...custom.filter((s) => s.id !== next.id), next]))
  return next
}

function profileFor(scenario: IndustrialScenario, name: string) {
  return scenario.components.find((c) => c.name === name.trim()) || scenario.components.find((c) => c.name === '*')
}
export function allowedCardKinds(scenario: IndustrialScenario, name: string): CardKind[] {
  const profile = profileFor(scenario, name)
  return kinds.filter((k) => profile?.cards[k])
}
export function applyScenario(scenario: IndustrialScenario, part: PartSpec): PartSpec {
  const profile = profileFor(scenario, part.name)
  if (!profile || !part.cardKinds.length || part.cardKinds.some((k) => !profile.cards[k]))
    throw new Error(part.name + ' 的卡型不符合所选场景。')
  const requiredFieldsByCard = { ...part.requiredFieldsByCard }
  const requiredRuleKeys = { ...part.requiredRuleKeys }
  for (const kind of part.cardKinds) {
    const spec = profile.cards[kind]!
    requiredFieldsByCard[kind] = [...new Set([...(requiredFieldsByCard[kind] || []), ...spec.fields])]
    requiredRuleKeys[kind] = [...new Set([...(requiredRuleKeys[kind] || []), ...spec.ruleKeys])]
  }
  return { ...part, requiredFieldsByCard, requiredRuleKeys }
}

export function convertLength(input: string, from: LengthUnit, to: LengthUnit): number {
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(input.trim())) throw new Error('请输入非负有限数值。')
  const result = (Number(input.trim()) * millimetres[unit(from)]) / millimetres[unit(to)]
  if (!Number.isFinite(result)) throw new Error('长度超过可换算范围。')
  return Number(result.toPrecision(14))
}
export function lookupDrawings<T extends Pick<PartSpec, 'name' | 'drawingNumber' | 'source'>>(
  items: T[],
  keyword: string,
): T[] {
  const key = keyword.trim().toLowerCase()
  return key ? items.filter((item) => (item.drawingNumber + ' ' + item.name).toLowerCase().includes(key)) : []
}
