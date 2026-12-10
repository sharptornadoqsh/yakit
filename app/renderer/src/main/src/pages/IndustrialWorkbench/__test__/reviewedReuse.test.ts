import { describe, expect, it, vi } from 'vitest'
import { createWorkflow, evaluateCard, recordArtifact, setPartFact } from '../cardWorkflow'
import type { ReviewedRule } from '../cardRecords'
import type { Candidate, WorkSession } from '../sessionData'
import { reusableRules } from '../reviewedReuse'

const source = {
  libraryId: '库甲',
  id: '条目一',
  title: '零件规则',
  text: '按核准清单复核。此项不计工时，无附图。',
  page: 3,
}
const part: Candidate = {
  id: '件一',
  name: '检验样件',
  drawingNumber: 'DEMO-1',
  drawingRevision: 'A',
  source: '本批图纸第1页',
  cardKinds: ['machining'],
  requiredFields: ['材质'],
  requiredRuleKeys: { machining: ['核对'] },
  excluded: false,
  reason: '',
}
function batch(id: string, item: Candidate): WorkSession {
  const flow = setPartFact(createWorkflow([item], ['库甲']), item.id, '材质', '样例甲', '本件图纸第1页')
  return {
    id,
    updated: 1,
    scene: '工艺卡',
    sceneRevision: 1,
    libraryIds: ['库甲'],
    drawings: [],
    candidates: [item],
    flow,
    rules: [],
    records: {},
  }
}
function previous(): WorkSession {
  const p = { ...part, id: '上批件' }
  const s = batch('上批', p)
  const r: ReviewedRule = {
    partId: p.id,
    partName: p.name,
    drawingNumber: p.drawingNumber,
    drawingRevision: 'A',
    cardKind: 'machining',
    role: 'process',
    enabled: true,
    ruleKey: '核对',
    quote: '按核准清单复核。',
    libraryId: '库甲',
    entryId: source.id,
    documentId: '规程甲',
    version: 'V1',
    location: '第三页',
    time: { mode: 'not_applicable', excerpt: '此项不计工时' },
    sketch: { mode: 'not_applicable', excerpt: '无附图' },
    lookup: p.name,
    sources: [source],
  }
  s.rules = [r, { ...r, role: 'format', ruleKey: '格式', time: undefined, sketch: undefined }]
  const ev = evaluateCard(s.flow!, p.id, 'machining', s.rules)
  s.records.saved = {
    id: 'saved',
    createdAt: '2026-12-10',
    part: p,
    kind: 'machining',
    inputKey: ev.inputKey,
    facts: s.flow!.facts[p.id],
    rules: s.rules,
    operationOrder: ['核对'],
  }
  s.flow = recordArtifact(s.flow!, p.id, 'machining', s.rules, 'saved', ev.inputKey)
  return s
}
const lookup = () => vi.fn(async () => [source])
describe('本批复用经核准的引用', () => {
  it('同图同版同工况的原文只查一次，不复制任何前次制品或现场事实', async () => {
    const s = batch('本批', part),
      past = previous(),
      search = lookup()
    const rules = await reusableRules(s, [past], part, 'machining', search)
    expect(rules).toHaveLength(2)
    expect(rules.every((r) => r.partId === part.id)).toBe(true)
    expect(search).toHaveBeenCalledTimes(1)
    expect(evaluateCard(s.flow!, part.id, 'machining', rules).status).toBe('eligible')
    expect(s.records).toEqual({})
    expect(s.flow!.artifacts).toEqual({})
  })
  it('图纸版次、事实、场景版次、指定库或确认的路线有差别时不复用', async () => {
    const past = previous()
    for (const different of [
      { ...part, drawingRevision: 'B' },
      { ...part, drawingNumber: '另图' },
      { ...part, requiredRuleKeys: { machining: ['另序'] } },
    ]) {
      expect(await reusableRules(batch('本批', different), [past], different, 'machining', lookup())).toEqual([])
    }
    const s = batch('本批', part)
    for (const variant of [
      { ...s, sceneRevision: 2 },
      { ...s, libraryIds: ['库乙'] },
      { ...s, reuseReviewed: false },
      { ...s, flow: setPartFact(s.flow!, part.id, '材质', '样例乙', '本件图纸') },
    ]) {
      expect(await reusableRules(variant, [past], part, 'machining', lookup())).toEqual([])
    }
  })
  it('失效、改版、缺来源或存在应用过的不同规范时退回重新核对', async () => {
    const s = batch('本批', part),
      past = previous()
    expect(await reusableRules(s, [past], part, 'machining', async () => [{ ...source, page: 4 }])).toEqual([])
    expect(
      await reusableRules(s, [past], part, 'machining', async () => {
        throw Error('知识库不可用')
      }),
    ).toEqual([])
    const other = previous()
    other.id = '另一批'
    const updated = other.records.saved.rules.map((r) => ({ ...r, location: '另节' }))
    other.rules = updated
    other.records.saved.rules = updated
    const ev = evaluateCard(other.flow!, '上批件', 'machining', updated)
    other.records.saved.inputKey = ev.inputKey
    other.flow = recordArtifact(other.flow!, '上批件', 'machining', updated, 'saved', ev.inputKey)
    expect(await reusableRules(s, [past, other], part, 'machining', lookup())).toEqual([])
    past.records.saved.rules[0].sources = []
    expect(await reusableRules(s, [past], part, 'machining', lookup())).toEqual([])
  })
  it('原卡需要的图片、工时数值和已撤销的卡不进入下一批', async () => {
    const s = batch('本批', part),
      past = previous()
    past.records.saved.rules[0].time = { mode: 'required', value: '8 min', excerpt: '8 min' }
    expect(await reusableRules(s, [past], part, 'machining', lookup())).toEqual([])
    const stale = previous()
    stale.flow!.artifacts = {}
    expect(await reusableRules(s, [stale], part, 'machining', lookup())).toEqual([])
  })
})
