import type { CardKind, PartSpec, RuleEvidence } from './cardWorkflow'

export interface SourceEntry {
  id: string
  libraryId: string
  title: string
  text: string
  page?: number
}
export interface Requirement {
  mode: 'required' | 'not_applicable'
  excerpt: string
  value?: string
  reference?: { entryId: string; documentId: string; version: string; location: string }
}
export interface ReviewedRule extends RuleEvidence {
  entryId: string
  time?: Requirement
  sketch?: Requirement
  image?: string
  imageName?: string
  lookup?: string
  sources?: SourceEntry[]
}
export interface CardRecord {
  id: string
  createdAt: string
  part: PartSpec
  kind: CardKind
  inputKey: string
  facts: Record<string, { value: string; source: string }>
  rules: ReviewedRule[]
  operationOrder?: string[]
}

// 只核对原文中的完整数量，不能从“15 min”截取“5 min”，也不把区间端点当成定额。
function containsDuration(excerpt: string, value: string) {
  const quantity = /\d+(?:[.,]\d+)?\s*(?:小时|分钟|秒钟?|时|分|min|h|s)(?:\s*\/\s*件)?/gi
  const normalize = (s: string) => s.replace(/\s/g, '').toLowerCase()
  for (const match of excerpt.matchAll(quantity)) {
    if (normalize(match[0]) !== normalize(value)) continue
    const before = excerpt.slice(0, match.index).trimEnd()
    const after = excerpt.slice(match.index! + match[0].length).trimStart()
    if (/[\d.,～~—–<>≤≥+-]$/.test(before) || /(?:[至到]|[<>!]=|不少于|不超过|至少|至多)$/.test(before)) continue
    if (/^[a-z\d/～~—–<>≤≥+-]|^[至到]\s*\d/i.test(after)) continue
    return true
  }
  return false
}

export function reviewError(rule: ReviewedRule, entry: SourceEntry, related: SourceEntry[] = []): string {
  if (rule.libraryId !== entry.libraryId || rule.entryId !== entry.id) return '知识来源与检索命中不一致。'
  if (![rule.documentId, rule.version, rule.location, rule.ruleKey, rule.quote].every((v) => v.trim())) {
    return '请填写来源文档、版次、位置、规则标识及引用原文。'
  }
  if (!entry.text.includes(rule.quote)) return '引用必须是当前知识条目中可逐字定位的原文。'
  if (!rule.enabled) return '仅可登记已与原件核对、当前有效且适用于本件的依据。'
  if (rule.role === 'process') {
    if (!rule.drawingNumber?.trim() || !rule.drawingRevision?.trim()) {
      return '请先核实本件图号和图纸修订，再登记这道工序的适用依据。'
    }
    for (const [label, requirement] of [
      ['工时', rule.time],
      ['工序图', rule.sketch],
    ] as const) {
      const ref = requirement?.reference
      const source = ref ? related.find((item) => item.libraryId === entry.libraryId && item.id === ref.entryId) : entry
      if (ref && ![ref.documentId, ref.version, ref.location].every((field) => field.trim()))
        return '补充依据缺少原文档、版次或定位。'
      if (!requirement?.excerpt?.trim() || !source?.text.includes(requirement.excerpt)) {
        return `请引用原文说明${label}的实际要求或不适用依据。`
      }
    }
    if (rule.time?.mode === 'required') {
      const raw = rule.time.value?.trim()
      if (
        !raw ||
        !/^\d+(?:[.,]\d+)?\s*(?:小时|分钟|秒钟?|时|分|min|h|s)(?:\s*\/\s*件)?$/i.test(raw) ||
        !containsDuration(rule.time.excerpt, raw)
      ) {
        return '工时必须有原文中可定位的核定数值和单位；只有公式或待定说明时暂不出卡。'
      }
    }
    if (rule.sketch?.mode === 'required' && !rule.image?.match(/^data:image\/(png|jpeg);base64,/)) {
      return '本工序需要工序图，请附已核对的 PNG 或 JPEG 图样。'
    }
  }
  return ''
}

export function routeIssue(route: string[], rules: ReviewedRule[]): string {
  if (!route.length) return '尚未据原件确认完整工序顺序。'
  const operations = rules.filter((r) => r.role === 'process')
  if (operations.some((r) => !route.includes(r.ruleKey))) return '已引用的工序不在确认路线内，请核对完整路线。'
  for (const key of route) {
    const matches = operations.filter((r) => r.ruleKey === key)
    if (!matches.length) return '缺少必需工序依据：' + key
    const signatures = matches.map((r) =>
      JSON.stringify([
        r.quote,
        r.time?.mode,
        r.time?.value,
        r.time?.excerpt,
        r.sketch?.mode,
        r.sketch?.excerpt,
        r.image,
      ]),
    )
    if (new Set(signatures).size > 1) return '同一道工序的具体要求冲突：' + key
  }
  return ''
}

export function reviewedKey(rule: ReviewedRule) {
  return JSON.stringify([
    rule.partId,
    rule.cardKind,
    rule.ruleKey,
    rule.libraryId,
    rule.entryId,
    rule.role,
    rule.reviewRevision,
  ])
}

export async function verifySources(
  rules: ReviewedRule[],
  search: (library: string, keyword: string) => Promise<SourceEntry[]>,
) {
  const valid = new Set<string>()
  const notes = new Set<string>()
  const cache = new Map<string, Promise<SourceEntry[]>>()
  for (const rule of rules) {
    const key = JSON.stringify([rule.libraryId, rule.lookup])
    if (!rule.sources?.length || !rule.lookup) {
      notes.add('旧记录缺少原文快照，请重新对照出处。')
      continue
    }
    if (!cache.has(key)) cache.set(key, search(rule.libraryId, rule.lookup))
    try {
      const hits = await cache.get(key)!
      const primary = hits.find((hit) => hit.libraryId === rule.libraryId && hit.id === rule.entryId)
      if (
        primary &&
        !reviewError(rule, primary, hits) &&
        rule.sources.every((source) =>
          hits.some(
            (hit) =>
              hit.libraryId === source.libraryId &&
              hit.id === source.id &&
              hit.title === source.title &&
              hit.text === source.text &&
              hit.page === source.page,
          ),
        )
      ) {
        valid.add(reviewedKey(rule))
      } else {
        notes.add(rule.documentId + ' 的条目已改变或不再命中；需要重新复核。')
      }
    } catch (e) {
      notes.add('未能复核库 ' + rule.libraryId + ' 的现行原文：' + (e instanceof Error ? e.message : String(e)))
    }
  }
  return { valid, notes: [...notes] }
}

export function downloadRecord(filename: string, value: unknown) {
  downloadText(filename, JSON.stringify(value, null, 2), 'application/json;charset=utf-8')
}

export function downloadText(filename: string, body: string, type = 'text/markdown;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([body], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename.replace(/[\\/:*?"<>|]/g, '_')
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
