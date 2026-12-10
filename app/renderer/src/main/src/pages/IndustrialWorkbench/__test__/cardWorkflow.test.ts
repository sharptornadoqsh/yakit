import { describe, expect, it } from 'vitest'
import {
  canAssemble,
  createWorkflow,
  evaluateCard,
  recordArtifact,
  selectLibraries,
  setPartFact,
  type CardKind,
  type CardWorkflow,
  type PartSpec,
  type RuleEvidence,
} from '../cardWorkflow'

const part = (overrides: Partial<PartSpec> = {}): PartSpec => ({
  id: 'A',
  name: '部件甲',
  drawingNumber: '图甲',
  drawingRevision: '版一',
  source: '图册甲/页一',
  cardKinds: ['machining'],
  requiredFields: [],
  ...overrides,
})
const rule = (overrides: Partial<RuleEvidence> = {}): RuleEvidence => ({
  libraryId: '库甲',
  documentId: '文件甲',
  version: '版一',
  location: '第一节',
  quote: '经核定的示例依据。',
  partName: '部件甲',
  cardKind: 'machining',
  role: 'process',
  enabled: true,
  ruleKey: '路线',
  ...overrides,
})
const format = (kind: CardKind): RuleEvidence =>
  rule({
    cardKind: kind,
    role: 'format',
    ruleKey: '格式',
    partName: '*',
    documentId: '格式要求',
    quote: '示例卡片格式。',
  })
const rules = [rule(), format('machining')]
const make = (parts = [part()]): CardWorkflow => createWorkflow(parts, ['库甲'])
const card = (state: CardWorkflow, evidence = rules) => evaluateCard(state, 'A', 'machining', evidence)
const attach = (state: CardWorkflow, id: string, kind: CardKind, evidence: RuleEvidence[]) =>
  recordArtifact(state, id, kind, evidence, 'file:' + id + '/' + kind, evaluateCard(state, id, kind, evidence).inputKey)

describe('工控件与卡片核对', () => {
  it('只向核准实例提供规则，复核记录版次变化撤销旧制品', () => {
    const state = make([part(), part({ id: 'B' })])
    const scoped = [
      rule({ partId: 'A', drawingNumber: '图甲', drawingRevision: '版一', reviewRevision: '复核一' }),
      format('machining'),
    ]
    const ready = attach(state, 'A', 'machining', scoped)
    expect(evaluateCard(ready, 'B', 'machining', scoped).status).toBe('blocked')
    expect(card(ready, [rule({ partId: 'A', reviewRevision: '复核二' }), scoped[1]]).artifactId).toBeUndefined()
  })
  it('先登记而未绑定图版的历史工序，不随之后补录的新修订自动生效', () => {
    const state = make([part({ drawingRevision: '' })])
    const old = [rule({ partId: 'A', drawingNumber: '图甲' }), format('machining')]
    expect(card(state, old).status).toBe('needs_input')
    expect(card(setPartFact(state, 'A', 'drawingRevision', 'B', '标题栏'), old).status).toBe('blocked')
  })
  it('不把空清单、空库和无制品的候选卡报告为齐套', () => {
    expect(canAssemble(make([]), rules)).toBe(false)
    expect(card(selectLibraries(make(), [])).citations).toEqual([])
    expect(card(make()).status).toBe('eligible')
    expect(canAssemble(make(), rules)).toBe(false)
    expect(() => createWorkflow([part(), part()], ['库甲'])).toThrow()
    expect(() => make([part({ cardKinds: [] })])).toThrow()
    expect(() => evaluateCard(make(), 'A', 'assembly', rules)).toThrow()
  })

  it('只接受所选库、相同卡型/部件且有效可追溯的规则', () => {
    const invalid = [
      rule({ libraryId: '库乙' }),
      rule({ enabled: false }),
      rule({ version: '' }),
      rule({ location: '  ' }),
      rule({ quote: '' }),
      rule({ documentId: '' }),
      rule({ partName: '部件甲组件' }),
      rule({ partName: '*' }),
      rule({ cardKind: 'assembly' }),
      rule({ drawingRevision: '另版' }),
      rule({ drawingNumber: '另一件' }),
    ]
    const result = card(make(), [...invalid, format('machining')])
    expect(result.status).toBe('blocked')
    expect(result.citations).toEqual([format('machining')])
    expect(card(make()).citations).toContainEqual(rule())
    expect(card(make(), [...rules, ...rules]).citations).toHaveLength(2)
  })

  it('缺哪个角色和场景条款就报哪个缺口，不用相似文档顶替', () => {
    const state = make([part({ requiredRuleKeys: { machining: ['检验条款'] } })])
    expect(card(state, [rules[0]]).issues.join('')).toContain('格式')
    expect(card(state).issues.join('')).toContain('检验条款')
    expect(card(state, [...rules, rule({ ruleKey: '检验条款' })]).status).toBe('eligible')
  })

  it('同键不同条文保留两份出处并阻塞，不靠返回顺序裁决', () => {
    const conflict = rule({ version: '版二', quote: '另一条不能自动裁决的规则。' })
    const evidence = [...rules, conflict]
    const a = card(make(), evidence)
    expect(a.status).toBe('blocked')
    expect(a.issues.join('')).toContain('冲突')
    expect(a.citations).toContainEqual(conflict)
    expect(a.inputKey).toBe(card(make(), [...evidence].reverse()).inputKey)
    expect(() => recordArtifact(make(), 'A', 'machining', evidence, 'file:1', a.inputKey)).toThrow()
  })

  it('部件事实未知时保留缺项；与事实不匹配的条件分支不追问其他字段', () => {
    const evidence = [rule({ when: { 材料: '类别甲', 特征: '已确认' } }), format('machining')]
    const state = make([part({ drawingRevision: '' })])
    expect(card(state, evidence).missingFields).toEqual(expect.arrayContaining(['drawingRevision', '材料', '特征']))
    expect(() => setPartFact(state, 'A', '材料', '类别甲', ' ')).toThrow()
    const known = setPartFact(
      setPartFact(state, 'A', 'drawingRevision', '版二', '原图标题栏'),
      'A',
      '材料',
      '类别乙',
      '本件图纸',
    )
    expect(card(known, evidence).status).toBe('blocked')
    expect(card(known, evidence).missingFields).toEqual([])
    const corrected = setPartFact(
      setPartFact(known, 'A', '材料', '类别甲', '更正后的图纸'),
      'A',
      '特征',
      '已确认',
      '明细表',
    )
    expect(card(corrected, evidence).status).toBe('eligible')
    expect(card(corrected, []).status).toBe('blocked')
  })

  it('相同名称不同图号与同件两种卡型独立；另一件等待不阻塞本件', () => {
    const parts = [
      part({ cardKinds: ['machining', 'assembly'], requiredFieldsByCard: { assembly: ['装配依据编号'] } }),
      part({ id: 'B', drawingNumber: '图乙', requiredFields: ['图面标注'] }),
    ]
    const evidence = [...rules, rule({ cardKind: 'assembly' }), format('assembly')]
    let state = attach(make(parts), 'A', 'machining', evidence)
    expect(evaluateCard(state, 'A', 'machining', evidence).status).toBe('card_ready')
    expect(evaluateCard(state, 'B', 'machining', evidence).status).toBe('needs_input')
    state = attach(setPartFact(state, 'A', '装配依据编号', '示例甲', '原图'), 'A', 'assembly', evidence)
    expect(canAssemble(state, evidence)).toBe(false)
    state = attach(setPartFact(state, 'B', '图面标注', '示例乙', '图乙/页一'), 'B', 'machining', evidence)
    expect(canAssemble(JSON.parse(JSON.stringify(state)), evidence)).toBe(true)
    state = setPartFact(state, 'A', '装配依据编号', '修订后的示例甲', '复核记录')
    expect(evaluateCard(state, 'A', 'machining', evidence).status).toBe('card_ready')
    expect(evaluateCard(state, 'B', 'machining', evidence).status).toBe('card_ready')
    expect(evaluateCard(state, 'A', 'assembly', evidence).artifactId).toBeUndefined()
    expect(canAssemble(state, evidence)).toBe(false)
  })

  it('事实变更、库撤销、规则版本变化或迟到的输出不能发布旧产物', () => {
    let state = attach(make(), 'A', 'machining', rules)
    const first = card(state)
    expect(canAssemble(state, rules)).toBe(true)
    expect(card(state, [rule({ version: '版二' }), rules[1]]).artifactId).toBeUndefined()
    state = selectLibraries(selectLibraries(state, []), ['库甲'])
    expect(() => recordArtifact(state, 'A', 'machining', rules, 'file:old', first.inputKey)).toThrow()
    expect(card(state).status).toBe('eligible')
    state = setPartFact(state, 'A', 'drawingRevision', '版一', '核对记录')
    const beforeEdit = card(state).inputKey
    state = setPartFact(
      setPartFact(state, 'A', 'drawingRevision', '版二', '核对记录'),
      'A',
      'drawingRevision',
      '版一',
      '核对记录',
    )
    expect(() => recordArtifact(state, 'A', 'machining', rules, 'file:old', beforeEdit)).toThrow()
    expect(() => recordArtifact(state, 'A', 'machining', rules, '', card(state).inputKey)).toThrow()
  })

  it('多个任务不能冒用同一个制品，撤选无关库不影响当前输出', () => {
    const two = make([part(), part({ id: 'B', drawingNumber: '图乙' })])
    let state = attach(selectLibraries(two, ['库甲', '库乙']), 'A', 'machining', rules)
    state = selectLibraries(state, ['库甲'])
    expect(card(state).artifactId).toBe('file:A/machining')
    const other = evaluateCard(state, 'B', 'machining', rules)
    expect(() => recordArtifact(state, 'B', 'machining', rules, 'file:A/machining', other.inputKey)).toThrow()
  })
})
