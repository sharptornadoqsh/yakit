import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { webcrypto } from 'node:crypto'
import JSZip from 'jszip'
import {
  collectRodEvidence,
  checkRodReview,
  differentValues,
  prepareRodFields,
  rodFields,
  validateRodEdits,
} from '../rodEvidence'
import { createWorkflow, evaluateCard, selectLibraries, setPartFact, type PartSpec } from '../cardWorkflow'
import { buildRodWorkbook } from '../rodWorkbook'
import { readVector } from '../rodSketch'
import { hardnessIssue, minutes, rodOperationIssue } from '../rodOperation'
import { reviewError, routeIssue, type CardRecord, type ReviewedRule, type SourceEntry } from '../cardRecords'
import { advanceBatch } from '../batchExecution'
import type { WorkSession } from '../sessionData'
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import RodEvidenceDialog from '../RodEvidenceDialog'

const part: PartSpec = {
  id: 'p',
  name: '活塞杆',
  drawingNumber: 'TEST100.TY-01',
  drawingRevision: 'A',
  source: '合成图册第7页',
  cardKinds: ['machining'],
  requiredFields: [],
}
const wf = () => createWorkflow([part], ['here'])
const entry = (id: string, text: string): SourceEntry => ({ id, libraryId: 'here', title: '工艺记录', text, page: 7 })
const direct = entry('part', '图号：TEST100.TY-01；图纸修订：A；材料牌号：30CrMnSi；表面处理：按本件协议。')
const byGrade = entry('rule', '调质处理：其中调质硬度规则，27SiMn材质HB250-280及30CrMnSi材质HB260-290，其他材质按图。')
const vector =
  'data:image/svg+xml;base64,' +
  Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="450" height="120"><path d="M10 60 H440" stroke="black"/><text x="50" y="40">验证用图</text></svg>',
  ).toString('base64')
const fixturePng =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
afterEach(() => vi.unstubAllGlobals())
describe('挂载库与图纸字段', () => {
  it('核对窗口直接显示挂载库候选，图面另有原标时显示差异裁决而非覆盖', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const state = setPartFact(wf(), 'p', '调质硬度', '250～280 HB', '第7页条款1')
    HTMLDialogElement.prototype.showModal ||= function () {
      this.open = true
    }
    HTMLDialogElement.prototype.close ||= function () {
      this.open = false
    }
    try {
      render(
        createElement(RodEvidenceDialog, {
          part,
          flow: state,
          search: async () => [direct, byGrade],
          onClose: () => {},
          onSave: () => {},
        }),
      )
      await screen.findByDisplayValue('30CrMnSi')
      const group = screen.getByRole('group', { name: /调质硬度.*取值冲突/ })
      expect(within(group).getByLabelText('图纸原标（未注可写“图纸未注”）')).toHaveValue('250～280 HB')
      fireEvent.click(within(group).getByRole('button', { name: '采用此候选' }))
      expect(within(group).getByLabelText('核定值')).toHaveValue('260-290 HB')
      expect(within(group).getByLabelText('本件差异裁决依据')).toBeRequired()
      expect(screen.getByRole('button', { name: '保存本件核对' })).toBeDisabled()
    } finally {
      cleanup()
    }
  })
  it('本件同版值与按材质适用的规则可预填，不从其他件、异版、停用或未挂载库填值', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const fn = vi.fn(async (_library: string, _query: string) => [
      direct,
      byGrade,
      entry('other', direct.text.replace('TEST100.TY-01', 'TEST100.TY-010')),
      entry('old', direct.text.replace('修订：A', '修订：B')),
      { ...direct, id: 'disabled', title: '停用' },
      { ...direct, id: 'bad', libraryId: 'not-selected' },
    ])
    const snapshot = await collectRodEvidence(part, wf(), fn)
    expect(fn.mock.calls.every((c) => c[0] === 'here')).toBe(true)
    expect([...new Set(snapshot.hits.map((h) => h.entry))].sort()).toEqual(['part', 'rule'])
    const { edits } = prepareRodFields(part, wf(), snapshot)
    expect(edits['材料牌号'].value).toBe('30CrMnSi')
    expect(edits['调质硬度'].value).toBe('260-290 HB')
    expect(edits['表面处理要求'].value).toBe('按本件协议')
    expect(differentValues(['HB260-290', '260～290 HB'])).toBe(false)
  })
  it('查档等价不改写牌号，图纸与适用规则矛盾必须登记裁决，换库或换版后已核定引用失效', async () => {
    vi.stubGlobal('crypto', webcrypto)
    let state = setPartFact(wf(), 'p', '调质硬度', '250～280 HB', '图纸第7页条款1')
    state = setPartFact(state, 'p', '材料牌号', '30CrMnSi', '第7页标题栏')
    state = setPartFact(state, 'p', '表面处理要求', '按本件协议', '第7页条款4')
    const ref = entry('alias', '工时查档时30CrMnSi与30CrMnSiA双向匹配。')
    const query = async () => [direct, ref, byGrade]
    const snapshot = await collectRodEvidence(part, state, query)
    const { originals, edits } = prepareRodFields(part, state, snapshot)
    for (const field of rodFields)
      if (!edits[field].value) edits[field] = { value: '本试件不适用', source: '合成图第7页', decision: '' }
    expect(edits['调质硬度'].value).toBe('250～280 HB')
    expect(validateRodEdits(snapshot, originals, edits)).toContain('裁决')
    edits['调质硬度'].decision = '按本版图纸第7页技术要求1'
    expect(validateRodEdits(snapshot, originals, edits)).toBe('')
    state.rodReviews = {
      p: { binding: snapshot.binding, signature: snapshot.signature, originals, notes: {}, evidence: snapshot.hits },
    }
    await expect(checkRodReview(part, state, query)).resolves.toBeUndefined()
    await expect(
      checkRodReview(part, state, async () => [{ ...direct, text: direct.text + '\n来源变更' }, ref, byGrade]),
    ).rejects.toThrow('变化')
    await expect(checkRodReview(part, selectLibraries(state, ['different']), query)).rejects.toThrow('核对')
  })
  it('零命中无默认材料和硬度，检索失败或无挂载库不放行', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const state = wf(),
      snapshot = await collectRodEvidence(part, state, async () => [])
    expect(prepareRodFields(part, state, snapshot).edits['材料牌号'].value).toBe('')
    expect(evaluateCard(state, 'p', 'machining', []).missingFields).toContain('调质硬度')
    await expect(
      collectRodEvidence(part, state, async () => {
        throw Error('离线')
      }),
    ).rejects.toThrow('离线')
    await expect(collectRodEvidence(part, selectLibraries(state, []), async () => [])).rejects.toThrow('挂载')
  })
})
const quote = '按本序已核定图样加工。',
  source = '图号：TEST100.TY-01；图纸修订：A；粗车：' + quote + ' 机器：7.5 min/件；人工：2 min/件；需附图。'
const op: ReviewedRule = {
  partId: 'p',
  partName: '活塞杆',
  cardKind: 'machining',
  drawingNumber: part.drawingNumber,
  drawingRevision: 'A',
  role: 'process',
  ruleKey: '0',
  libraryId: 'here',
  entryId: 'op',
  documentId: '合成规程',
  version: 'A',
  location: '第1页',
  enabled: true,
  quote,
  time: { mode: 'required', excerpt: '机器：7.5 min/件；人工：2 min/件' },
  sketch: { mode: 'required', excerpt: '需附图' },
  image: vector,
  operation: { name: '粗车', machine: '7.5 min/件', labor: '2 min/件', drawingCheck: '合成工序图，原生轮廓核对记录1' },
}
const format: ReviewedRule = { ...op, role: 'format', ruleKey: 'F', image: undefined, operation: undefined }
function card(): CardRecord {
  const ops = Array.from({ length: 12 }, (_, i) =>
    i === 0
      ? op
      : {
          ...op,
          ruleKey: String(i * 5),
          quote: '按已核对条款精车。',
          sketch: { mode: 'not_applicable' as const, excerpt: '共用图不重复插入' },
          operation: { ...op.operation!, name: i % 3 === 0 ? '精车' : '加工' },
          image: undefined,
        },
  )
  return {
    id: 'test',
    createdAt: '',
    kind: 'machining',
    part,
    inputKey: '',
    facts: Object.fromEntries(
      rodFields.map((k) => [
        k,
        { value: k === '材料牌号' ? '测试钢' : k === '调质硬度' ? '260-290 HB' : '试验值', source: '合成源' },
      ]),
    ),
    operationOrder: ops.map((r) => r.ruleKey),
    rules: [format, ...ops],
  }
}
describe('工艺卡栏目与封装', () => {
  it('按机器、人工、外协各自原文匹配；深孔长度不是分钟，调质正文不能覆盖本件硬度', () => {
    expect(reviewError(op, entry('op', source))).toBe('')
    expect(reviewError(op, entry('op', source.replace('TEST100.TY-01', 'OTHER99.TY-09')))).toContain('本件图号')
    expect(rodOperationIssue({ ...op.operation!, machine: '2 min/件' }, source, true, op.time!.excerpt)).toContain(
      '机器',
    )
    expect(rodOperationIssue({ name: '钻孔', outside: '0.84 m' }, '钻孔', true, '外协长度：0.84 m')).toBe('')
    expect(minutes('0.84 m')).toBeUndefined()
    expect(hardnessIssue([{ operation: { name: '调质处理' }, quote: '调质处理HB260-290' }], '250～280 HB')).toContain(
      '不一致',
    )
    expect(hardnessIssue([{ operation: { name: '调质处理' }, quote: '调质处理HB260-290' }], '260～290 HB')).toBe('')
    expect(routeIssue(['0', '10'], [op, { ...op, ruleKey: '10' }])).toContain('加 5')
    expect(() => readVector('data:image/png;base64,AA==')).toThrow()
    const raster =
      'data:image/svg+xml;base64,' +
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><image href="photo.png"/></svg>').toString('base64')
    expect(() => readVector(raster)).toThrow()
  })
  it('复开真实模板导出的多页工艺卡：原生单元格、页码、打印区、真实 SVG 与同框预览', async () => {
    const bytes = await buildRodWorkbook(
      card(),
      readFileSync(
        join(process.cwd(), 'app/renderer/src/main/src/pages/IndustrialWorkbench/assets/rod-process-card.xlsx'),
      ),
      async () => ({
        png: process.env.INDUSTRIAL_TEST_PREVIEW
          ? 'data:image/png;base64,' + readFileSync(process.env.INDUSTRIAL_TEST_PREVIEW).toString('base64')
          : fixturePng,
        width: 450,
        height: 120,
      }),
    )
    const pack = await JSZip.loadAsync(bytes, { checkCRC32: true })
    const doc = new DOMParser().parseFromString(
      await pack.file('xl/worksheets/sheet1.xml')!.async('text'),
      'application/xml',
    )
    const cell = (addr: string) => doc.querySelector('c[r="' + addr + '"]')?.textContent
    expect(cell('AH1')).toBe('TEST100.TY-01')
    expect(cell('E7')).toBe('测试钢')
    expect(cell('AJ13')).toBe('7.5')
    expect(cell('AK13')).toBe('2')
    expect(Number(cell('AL37'))).toBeGreaterThan(1)
    expect(cell('AL73')).toBe('2')
    expect(doc.querySelector('drawing')).toBeTruthy()
    expect(doc.querySelector('brk')?.getAttribute('id')).toBe('39')
    expect(await pack.file('xl/media/rod1.svg')!.async('text')).toContain('<path')
    expect(await pack.file('xl/drawings/drawing1.xml')!.async('text')).toContain('asvg:svgBlip')
    expect(await pack.file('xl/drawings/_rels/drawing1.xml.rels')!.async('text')).toContain('../media/rod1.png')
    if (process.env.INDUSTRIAL_SAMPLE_XLSX) writeFileSync(process.env.INDUSTRIAL_SAMPLE_XLSX, bytes)
  })
})

it('经对话挂载库生成单件；保留不同工序与单件记录，当前条目改变后阻断重用', async () => {
  vi.stubGlobal('crypto', webcrypto)
  let flow = wf()
  for (const k of rodFields) flow = setPartFact(flow, 'p', k, k === '调质硬度' ? '260-290 HB' : '试验值', '合成图第7页')
  const e = entry('op', source),
    entries = [direct, byGrade, e],
    search = async () => entries
  const snap = await collectRodEvidence(part, flow, search)
  flow.rodReviews = {
    p: { binding: snap.binding, signature: snap.signature, originals: {}, notes: {}, evidence: snap.hits },
  }
  const session: WorkSession = {
    id: 'chat',
    updated: 1,
    scene: 'drawing-cards',
    libraryIds: ['here'],
    drawings: [],
    flow,
    candidates: [{ ...part, excluded: false, reason: '', requiredRuleKeys: { machining: ['0'] } }],
    rules: [op, format].map((r) => ({ ...r, sources: [e], lookup: '活塞杆' })),
    records: {},
  }
  const ports = { search, nextId: () => 'card-1', persist: vi.fn(async () => {}) }
  const result = await advanceBatch(session, [{ part, kind: 'machining' }], ports)
  expect(result.created).toBe(1)
  expect(result.session.records['card-1'].operationOrder).toEqual(['0'])
  entries[0] = { ...direct, text: direct.text + '\n本次修订补充' }
  const changed = await advanceBatch(result.session, [{ part, kind: 'machining' }], ports)
  expect(changed.created).toBe(0)
  expect(changed.existing).toBe(0)
  expect(changed.held[0].issues.join()).toContain('字段依据已经变化')
})
