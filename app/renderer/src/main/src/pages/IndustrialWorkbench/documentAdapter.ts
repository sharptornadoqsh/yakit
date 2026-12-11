import { setPartFact, type CardWorkflow, type PartFact } from './cardWorkflow'

export interface DrawingFact {
  field: string
  value: string
  unit: string
  page: number
  location: string
  excerpt: string
}

export interface DrawingCandidate {
  drawingNumber: string
  name: string
  page: number
  sourceName: string
  drawingNotes?: string
  revision?: string
  facts?: DrawingFact[]
}

export interface PendingDrawingFacts {
  partId: string
  drawing: DrawingCandidate
}

export const drawingSourceRef = (row: DrawingCandidate) => row.sourceName + ' · 第 ' + row.page + ' 页'
const reserved = new Set([
  'id',
  'name',
  'drawingNumber',
  'drawingRevision',
  'revision',
  'source',
  'sourceName',
  '__proto__',
  'prototype',
  'constructor',
])
const hasOwn = (record: object, key: string) => Object.prototype.hasOwnProperty.call(record, key)
const clean = (value: unknown, label: string, limit: number): string => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) throw new Error(label + '为空或过长。')
  return value.trim()
}
const escapePattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const normalized = (text: string) => text.normalize('NFKC').replace(/\s+/g, ' ').trim()
const containsValue = (excerpt: string, value: string) => {
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return excerpt.includes(value)
  return new RegExp('(?:^|[^\\d.eE+-])' + escapePattern(value) + '(?![\\d.eE])').test(excerpt)
}

function parseFacts(raw: unknown, row: DrawingCandidate, declaredName: string): DrawingFact[] {
  if (!Array.isArray(raw) || raw.length > 100) throw new Error('每件图纸事实必须为最多 100 项的清单。')
  if (raw.length && !row.revision) throw new Error('有事实的图纸必须明确修订号。')
  const fields = new Set<string>()
  return raw.map((entry) => {
    const keys = ['field', 'value', 'unit', 'page', 'location', 'excerpt', 'drawingNumber', 'revision', 'sourceName']
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      Object.keys(entry).some((k) => !keys.includes(k))
    ) {
      throw new Error('事实包含未知字段或缺少结构。')
    }
    const field = clean(entry.field, '字段名', 100),
      value = clean(entry.value, '事实值', 300),
      unit = clean(entry.unit, '单位', 32)
    if (reserved.has(field) || fields.has(field)) throw new Error('事实字段重复或试图覆盖部件身份：' + field)
    fields.add(field)
    if (
      entry.page !== row.page ||
      (entry.drawingNumber !== undefined && entry.drawingNumber !== row.drawingNumber) ||
      (entry.revision !== undefined && entry.revision !== row.revision) ||
      (entry.sourceName !== undefined && entry.sourceName !== declaredName)
    ) {
      throw new Error('事实的图号、修订、来源图纸或页码与本条明细不符：' + field)
    }
    const location = clean(entry.location, '页内位置', 300),
      excerpt = clean(entry.excerpt, '图面摘录', 3000)
    const evidence = normalized(excerpt)
    if (!containsValue(evidence, normalized(value))) throw new Error('摘录不能定位申报的事实值：' + field)
    if (
      unit !== '无' &&
      !new RegExp('(?:^|[^A-Za-zμ])' + escapePattern(normalized(unit)) + '(?![A-Za-zμ0-9])', 'u').test(evidence)
    ) {
      throw new Error('摘录不能定位申报的单位：' + field)
    }
    return { field, value, unit, page: entry.page, location, excerpt }
  })
}

export function applyConfirmedDrawingFacts(
  state: CardWorkflow,
  partId: string,
  pending: PendingDrawingFacts,
  confirmed: boolean,
): CardWorkflow {
  if (confirmed !== true) return state
  const row = pending.drawing,
    part = state.parts.find((p) => p.id === partId)
  if (!part || pending.partId !== partId) throw new Error('待核事实不属于当前部件实例。')
  const known: Record<string, PartFact> = hasOwn(state.facts, partId) ? state.facts[partId] : {}
  const fieldValue = (key: 'name' | 'drawingNumber' | 'drawingRevision' | 'source') =>
    hasOwn(known, key) ? known[key].value : part[key]
  if (
    !row.revision ||
    !row.name ||
    !row.drawingNumber ||
    row.name !== fieldValue('name') ||
    row.drawingNumber !== fieldValue('drawingNumber') ||
    row.revision !== fieldValue('drawingRevision') ||
    drawingSourceRef(row) !== fieldValue('source')
  ) {
    throw new Error('部件名称、图号、修订或来源已变化，请重新核对图纸。')
  }
  const checked = parseFacts(row.facts || [], row, row.sourceName)
  const fields = [...new Set([...part.requiredFields, ...checked.map((fact) => fact.field)])]
  // 已核定的图面事实会显示在本件卡上；修订后应使这些卡的旧快照失效。
  let next =
    fields.length === part.requiredFields.length
      ? state
      : {
          ...state,
          parts: state.parts.map((item) => (item.id === partId ? { ...item, requiredFields: fields } : item)),
        }
  for (const fact of checked) {
    const value = fact.unit === '无' ? fact.value : fact.value + ' ' + fact.unit
    const source =
      drawingSourceRef(row) +
      ' · ' +
      row.drawingNumber +
      '（' +
      row.revision +
      '） · ' +
      fact.location +
      ' · 原文：' +
      fact.excerpt
    const old = hasOwn(known, fact.field) ? known[fact.field] : undefined
    if (old && (old.value !== value || old.source !== source))
      throw new Error('已有事实与待核清单值或出处不同，请人工处理：' + fact.field)
    if (!old) next = setPartFact(next, partId, fact.field, value, source)
  }
  return next
}

export async function identifyDrawing(file: File): Promise<DrawingCandidate[]> {
  if (/\.json$/i.test(file.name)) {
    if (file.size > 2 * 1024 * 1024) throw new Error('图纸清单不能超过 2 MiB。')
    let rows: unknown
    try {
      rows = JSON.parse(await file.text())
    } catch {
      throw new Error('图纸清单不是有效的 JSON 数组。')
    }
    if (!Array.isArray(rows) || rows.length === 0 || rows.length > 2000)
      throw new Error('清单应为包含 1 至 2000 条明细的数组。')
    const used = new Map<string, Set<string>>()
    return rows.map((row, index) => {
      if (
        !row ||
        typeof row.name !== 'string' ||
        !row.name.trim() ||
        typeof row.drawingNumber !== 'string' ||
        !row.drawingNumber.trim() ||
        typeof row.sourceName !== 'string' ||
        !row.sourceName.trim() ||
        !Number.isSafeInteger(row.page) ||
        row.page < 1
      ) {
        throw new Error('第 ' + (index + 1) + ' 条明细缺少名称、图号、来源图纸名或有效页码。')
      }
      const candidate: DrawingCandidate = {
        name: row.name.trim(),
        drawingNumber: row.drawingNumber.trim(),
        page: row.page,
        sourceName: row.sourceName.trim() + '（清单：' + file.name + '）',
      }
      if (row.revision !== undefined) candidate.revision = clean(row.revision, '修订号', 100)
      if (row.facts !== undefined) {
        candidate.facts = parseFacts(row.facts, candidate, row.sourceName.trim())
        const key = JSON.stringify([row.sourceName.trim(), candidate.drawingNumber, candidate.revision])
        const fields = used.get(key) || new Set<string>()
        for (const fact of candidate.facts) {
          if (fields.has(fact.field)) throw new Error('同一图号与修订的清单重复声明了事实：' + fact.field)
          fields.add(fact.field)
        }
        used.set(key, fields)
      }
      return candidate
    })
  }
  if (!/\.pdf$/i.test(file.name)) throw new Error('请选择 PDF 图纸或 JSON 图纸清单。')
  const desktop = (
    window as Window & { industrialDesktop?: { identifyDrawing?: (file: File) => Promise<DrawingCandidate[]> } }
  ).industrialDesktop
  if (!desktop?.identifyDrawing)
    throw new Error('此环境没有离线 PDF 识别能力，请导入含 name、drawingNumber、sourceName、page 的 JSON 清单。')
  return (await desktop.identifyDrawing(file)).map(({ name, drawingNumber, sourceName, page, drawingNotes }) => ({
    name,
    drawingNumber,
    sourceName,
    page,
    ...(drawingNotes ? { drawingNotes } : {}),
  }))
}
