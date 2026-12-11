import type { CardWorkflow, PartFact, PartSpec } from './cardWorkflow'
import type { SourceEntry } from './cardRecords'

const aliases: Record<string, string[]> = {
  材料牌号: ['材料牌号', '材料', '材质'],
  调质硬度: ['调质硬度', '调质要求', '硬度要求', '调质处理', '调质'],
  表面处理要求: ['表面处理要求', '表面处理', '防腐要求'],
  成品单重: ['成品单重', '单重', '重量'],
  杆头直径: ['杆头直径'],
  行程区直径: ['行程区直径'],
  螺纹规格: ['螺纹规格'],
  活塞杆总长: ['活塞杆总长', '成品总长', '零件总长'],
  辅区长度: ['辅区长度'],
  行程区长度: ['行程区长度'],
  杆头长度: ['杆头长度'],
  铣扁厚度: ['铣扁厚度', '扁厚'],
  钻孔大小: ['钻孔大小', '钻孔尺寸', '销孔直径'],
  最大直径及位置: ['最大直径及位置', '最大直径及所在位置'],
  是否留卡头: ['是否留卡头', '卡头预留量'],
  下料直径: ['下料直径', '毛坯直径'],
  下料长度: ['下料长度', '毛坯长度'],
  杆型: ['杆型', '活塞杆类型'],
}
export const rodFields = Object.keys(aliases)
export const criticalRodFields = ['材料牌号', '调质硬度', '表面处理要求']
export const isRod = (name: string, kind: string) =>
  kind === 'machining' &&
  /^(?:(?:电液控|内进液|长电液控|螺纹式|卡键式|一体式)\s*)*活塞杆(?:$|[\s（(φΦØ\d×xX-])/.test(name.trim())
export function rodBinding(flow: CardWorkflow, part: PartSpec) {
  const facts = flow.facts[part.id] || {}
  return JSON.stringify([
    part.id,
    ...(['name', 'drawingNumber', 'drawingRevision', 'source'] as const).map((k) => facts[k]?.value || part[k]),
    [...flow.selectedLibraryIds].sort().map((id) => [id, flow.libraryEpochs?.[id] || 0]),
  ])
}
export interface RodReview {
  binding: string
  signature: string
  originals: Record<string, PartFact>
  notes: Record<string, string>
  evidence: RodHit[]
}
export interface RodHit {
  field: string
  value: string
  text: string
  scope: 'part' | 'rule' | 'conditional'
  material?: string
  library: string
  entry: string
  title: string
  page?: number
}
export type RodSearch = (library: string, query: string) => Promise<SourceEntry[]>
const norm = (text: string) => text.normalize('NFKC').replace(/\s+/g, '').toUpperCase()
const escaped = (value: string) => value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')

export function rodSourceScope(entry: SourceEntry, number: string, revision: string) {
  const title = entry.title || ''
  const text = entry.text
  if (/停用|已作废|归档参考|参考待核/.test(title) || /(?:文档状态|启用状态)\s*[：:]\s*(?:停用|禁用|作废)/.test(text))
    return 'excluded'
  const joined = (title + '\n' + text).normalize('NFKC')
  const id = number.normalize('NFKC').trim()
  const owns = id && new RegExp('(?:^|[^A-Z0-9_.-])' + escaped(id) + '(?![A-Z0-9_.-])', 'i').test(joined)
  const namedIds = [...joined.matchAll(/(?:零件图号|图号)\s*[:：=|]\s*([A-Z][A-Z0-9_.-]*\d[A-Z0-9_.-]*)/gi)].map(
    (m) => m[1],
  )
  const caseIds = (joined.match(/\b[A-Z]{1,10}\d+[._-][\w.-]*\d\b/gi) || []).filter(
    (n) => !/^(?:HBW?|HRC|HV)\d/i.test(n),
  )
  if ([...namedIds, ...caseIds].some((n) => norm(n) !== norm(id))) return 'excluded'
  const versions = [
    ...joined.matchAll(/(?:图纸修订(?:号)?|修订号|图纸版次|图纸版本|修订|版次)\s*[:：=|]\s*([a-zA-Z0-9.-]+)/gi),
  ].map((m) => m[1])
  if (owns && versions.some((v) => norm(v) !== norm(revision))) return 'excluded'
  const scoped =
    !!owns &&
    !!revision.trim() &&
    versions.length > 0 &&
    !/示例|举例|查档|查表|双向匹配|参考案例|待核|未确认/.test(joined)
  return scoped ? 'part' : 'rule'
}
function extract(entry: SourceEntry, number: string, revision: string): RodHit[] {
  const scope = rodSourceScope(entry, number, revision)
  if (scope === 'excluded') return []
  const { title, text } = entry
  const joined = title + '\n' + text
  const scoped = scope === 'part'
  const hits: RodHit[] = []
  for (const line of text.split(/\r?\n/)) {
    if (/调质|热处理/.test(line) && !/示例|待核|举例|查档|参考案例/.test(joined)) {
      const clauses =
        /(?:^|[^A-Za-z0-9])([0-9]{1,3}[A-Za-z][A-Za-z0-9]{1,14})\s*(?:材质|材料|钢)?\s*(?:(?:的)?(?:调质)?硬度|为|应为|是|：|:|\s)*(?:(HBW?|HRC|HV)\s*(\d+(?:\.\d+)?\s*[-~～–至]\s*\d+(?:\.\d+)?)|(\d+(?:\.\d+)?\s*[-~～–至]\s*\d+(?:\.\d+)?)\s*(HBW?|HRC|HV))/gi
      for (const m of line.matchAll(clauses))
        hits.push({
          field: '调质硬度',
          value: (m[3] || m[4]) + ' ' + (m[2] || m[5]).toUpperCase(),
          scope: 'conditional',
          material: m[1],
          text: line.trim(),
          library: entry.libraryId,
          entry: entry.id,
          title,
          page: entry.page,
        })
    }
    for (const [field, names] of Object.entries(aliases)) {
      if (!names.some((k) => line.includes(k))) continue
      if (field === '调质硬度' && !/调质|热处理/.test(line)) continue
      const raw =
        new RegExp('(?:^|[\\s,，;；。|｜])(?:' + names.join('|') + ')\\s*(?:[：:=|｜])\\s*([^;；。|｜\\n]+)')
          .exec(line)?.[1]
          ?.trim() || ''
      const value = raw.split(/[,，]\s*(?=[\u3400-\u9fff]{1,8}\s*[：:])/)[0].trim()
      const validValue =
        !Object.values(aliases).flat().includes(value) &&
        (field !== '材料牌号' || /^(?=.*[A-Za-z0-9])[A-Za-z0-9./()（） -]+$/.test(value)) &&
        (field !== '调质硬度' || /(?:HBW?|HRC|HV)/i.test(value))
      const direct =
        scoped && !!value && validValue && !/如果|应按|参照|查表|匹配|参考|其他材质|按图纸|取决于/.test(line)
      hits.push({
        field,
        value: direct ? value : '',
        text: line.trim(),
        scope: direct ? 'part' : 'rule',
        library: entry.libraryId,
        entry: entry.id,
        title,
        page: entry.page,
      })
    }
  }
  return hits
}

export async function collectRodEvidence(part: PartSpec, flow: CardWorkflow, search: RodSearch) {
  const ids = [...new Set(flow.selectedLibraryIds)].sort()
  if (!ids.length) throw new Error('请先在当前对话挂载知识库。')
  const facts = flow.facts[part.id] || {}
  const number = facts.drawingNumber?.value || part.drawingNumber
  const revision = facts.drawingRevision?.value || part.drawingRevision
  const groups = [number, part.name + ' 材料牌号 调质硬度 表面处理', part.name + ' 识图 备料 尺寸 加工余量']
  const entries = new Map<string, SourceEntry>()
  for (const id of ids) {
    for (const query of [...new Set(groups.filter(Boolean))]) {
      const rows = await search(id, query)
      for (const row of rows) if (row.libraryId === id) entries.set(JSON.stringify([id, row.id]), row)
    }
  }
  const hits = [...entries.values()].flatMap((row) => extract(row, number, revision))
  hits.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b), 'en'))
  const used = new Set(hits.map((h) => JSON.stringify([h.library, h.entry])))
  const sources = [...entries]
    .filter(([k]) => used.has(k))
    .sort(([a], [b]) => a.localeCompare(b, 'en'))
    .map(([k, row]) => [k, row.title, row.page, row.text])
  const bytes = new TextEncoder().encode(JSON.stringify([hits, sources]))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const signature = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  return { hits, signature, binding: rodBinding(flow, part) }
}

export const rodHitSource = (h: RodHit) =>
  [h.title, h.page ? '第' + h.page + '页' : '', '库 ' + h.library, '条目 ' + h.entry, '原文：' + h.text]
    .filter(Boolean)
    .join(' · ')
export const differentValues = (values: string[]) =>
  new Set(
    values.filter(Boolean).map((v) =>
      norm(v)
        .replace(/[～~–至]/g, '-')
        .replace(/^(HBW?|HRC|HV)(\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?)$/, '$2$1'),
    ),
  ).size > 1
export const isValueHit = (hit: RodHit, material: string) =>
  hit.scope === 'part' || (hit.scope === 'conditional' && norm(hit.material || '') === norm(material))

export type RodSnapshot = Awaited<ReturnType<typeof collectRodEvidence>>
export async function checkRodReview(part: PartSpec, flow: CardWorkflow, search: RodSearch) {
  const review = flow.rodReviews?.[part.id]
  if (!review?.signature || review.binding !== rodBinding(flow, part))
    throw new Error('请先核对本件图纸与当前挂载库字段。')
  const snap = await collectRodEvidence(part, flow, search)
  if (snap.signature !== review.signature) throw new Error('挂载库的字段依据已经变化，请重新核对本件。')
}
export interface RodEdit {
  value: string
  source: string
  decision: string
}
export function prepareRodFields(part: PartSpec, flow: CardWorkflow, snap: RodSnapshot) {
  const previous = flow.rodReviews?.[part.id]
  const facts = flow.facts[part.id] || {}
  const originals =
    previous?.originals ||
    Object.fromEntries(
      rodFields.flatMap((field) => {
        const key = [field, ...aliases[field]].find((k) => facts[k])
        return key ? [[field, facts[key]]] : []
      }),
    )
  if (!previous && part.drawingNotes) {
    for (const line of part.drawingNotes.split('\n')) {
      const heat =
        /调质[^;；。]{0,16}?(?:(HBW?|HRC|HV)\s*(\d{2,3}\s*[-~～–至]\s*\d{2,3})|(\d{2,3}\s*[-~～–至]\s*\d{2,3})\s*(HBW?|HRC|HV))/i.exec(
          line,
        )
      if (heat && !originals['调质硬度'])
        originals['调质硬度'] = {
          value: (heat[2] || heat[3]) + ' ' + (heat[1] || heat[4]),
          source: part.source + ' · 技术要求 OCR，须对图：' + line,
        }
    }
  }
  const edits: Record<string, RodEdit> = {}
  for (const field of rodFields) {
    const drawing = originals[field]
    const hits = snap.hits.filter((h) => h.field === field && isValueHit(h, edits['材料牌号']?.value || ''))
    const values = [drawing?.value || '', ...hits.map((h) => h.value)]
    const validPrevious = previous?.binding === snap.binding && previous.signature === snap.signature
    const best = validPrevious
      ? facts[field]
      : drawing ||
        (!differentValues(values) && hits[0]
          ? { value: hits[0].value, source: '库候选：' + rodHitSource(hits[0]) }
          : undefined)
    edits[field] = {
      value: best?.value || '',
      source: best?.source || '',
      decision: validPrevious ? previous.notes[field] || '' : '',
    }
  }
  return { originals, edits }
}

export function validateRodEdits(
  snap: RodSnapshot,
  originals: Record<string, PartFact>,
  edits: Record<string, RodEdit>,
) {
  for (const field of rodFields) {
    const e = edits[field]
    if (criticalRodFields.includes(field) && (!originals[field]?.value.trim() || !originals[field]?.source.trim()))
      return field + '请对照原图登记原标和页内位置；未标注明确写“图纸未注”。'
    if (!e?.value.trim() || !e.source.trim() || /待核|待确认|建议值|待补|不详|未知|图纸未注/.test(e.value))
      return field + '缺少已核定的值和出处；无此结构请填写有依据的不适用。'
    const hits = snap.hits.filter((h) => h.field === field && isValueHit(h, edits['材料牌号']?.value || ''))
    if (
      differentValues([
        originals[field]?.value === '图纸未注' ? '' : originals[field]?.value || '',
        ...hits.map((h) => h.value),
        e.value,
      ]) &&
      !e.decision.trim()
    )
      return field + '有不同取值，请登记适用于本件、版次及订单的裁决依据。'
    if (
      e.source.startsWith('库候选：') &&
      !hits.some((h) => h.value === e.value && '库候选：' + rodHitSource(h) === e.source)
    )
      return field + '的核定值与所选知识库原文不同。'
  }
  return ''
}
