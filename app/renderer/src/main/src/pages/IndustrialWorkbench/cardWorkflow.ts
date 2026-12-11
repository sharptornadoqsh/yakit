import { isRod, rodBinding, rodFields, type RodReview } from './rodEvidence'

export type CardKind = 'machining' | 'assembly'

export interface PartSpec {
  id: string
  name: string
  drawingNumber: string
  drawingRevision: string
  source: string
  drawingNotes?: string
  cardKinds: CardKind[]
  requiredFields: string[]
  requiredFieldsByCard?: Partial<Record<CardKind, string[]>>
  requiredRuleKeys?: Partial<Record<CardKind, string[]>>
}

export interface RuleEvidence {
  partId?: string
  reviewRevision?: string
  libraryId: string
  documentId: string
  version: string
  location: string
  quote: string
  partName: string
  cardKind: CardKind
  role: 'process' | 'format'
  enabled: boolean
  ruleKey: string
  drawingNumber?: string
  drawingRevision?: string
  when?: Record<string, string>
}

export interface PartFact {
  value: string
  source: string
  revision?: number
}

interface Artifact {
  id: string
  inputKey: string
  fields: string[]
  libraries: string[]
}

export interface CardWorkflow {
  rodReviews?: Record<string, RodReview>
  parts: PartSpec[]
  selectedLibraryIds: string[]
  libraryEpochs?: Record<string, number>
  facts: Record<string, Record<string, PartFact>>
  artifacts: Record<string, Artifact>
}

export interface CardEvaluation {
  status: 'blocked' | 'needs_input' | 'eligible' | 'card_ready'
  missingFields: string[]
  issues: string[]
  citations: RuleEvidence[]
  inputKey: string
  artifactId?: string
}

const identityFields = ['name', 'drawingNumber', 'drawingRevision', 'source'] as const
const distinct = (values: string[]) => [...new Set(values)]
const present = (text: string | undefined) => typeof text === 'string' && Boolean(text.trim())
const cardId = (partId: string, kind: CardKind) => JSON.stringify([partId, kind])
const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined

function getPart(state: CardWorkflow, id: string): PartSpec {
  const part = state.parts.find((item) => item.id === id)
  if (!part) throw new Error('未找到当前部件')
  return part
}

export function createWorkflow(parts: PartSpec[], selectedLibraryIds: string[]): CardWorkflow {
  const ids = parts.map((part) => part.id)
  if (ids.some((id) => !present(id)) || new Set(ids).size !== ids.length) throw new Error('部件标识不能为空或重复')
  for (const part of parts) {
    if (
      part.cardKinds.length === 0 ||
      new Set(part.cardKinds).size !== part.cardKinds.length ||
      part.cardKinds.some((kind) => kind !== 'machining' && kind !== 'assembly')
    ) {
      throw new Error('每个纳入范围的部件必须有有效且不重复的卡型')
    }
  }
  return { parts, selectedLibraryIds: distinct(selectedLibraryIds.filter(present)), facts: {}, artifacts: {} }
}

export function selectLibraries(state: CardWorkflow, ids: string[]): CardWorkflow {
  const selectedLibraryIds = distinct(ids.filter(present))
  const removed = state.selectedLibraryIds.filter((id) => !selectedLibraryIds.includes(id))
  const increments = removed.map((id) => [id, (own(state.libraryEpochs || {}, id) || 0) + 1])
  const libraryEpochs = { ...state.libraryEpochs, ...Object.fromEntries(increments) }
  const artifacts = Object.fromEntries(
    Object.entries(state.artifacts).filter(([, item]) => item.libraries.every((id) => selectedLibraryIds.includes(id))),
  )
  return { ...state, selectedLibraryIds, libraryEpochs, artifacts }
}

export function setPartFact(
  state: CardWorkflow,
  partId: string,
  field: string,
  value: string,
  source: string,
): CardWorkflow {
  const part = getPart(state, partId)
  if (![field, value, source].every(present)) throw new Error('补录需要字段、值和来源')
  const previous = own(state.facts, partId) || {}
  const old = own(previous, field)
  const entry = { value: value.trim(), source: source.trim(), revision: (old?.revision || 0) + 1 }
  if (old?.value === entry.value && old.source === entry.source) return state
  const artifacts = { ...state.artifacts }
  for (const kind of part.cardKinds) {
    const key = cardId(partId, kind)
    if (artifacts[key]?.fields.includes(field)) delete artifacts[key]
  }
  const review = state.rodReviews?.[partId]
  const rodReviews =
    review && rodFields.includes(field)
      ? { ...state.rodReviews, [partId]: { ...review, signature: '' } }
      : state.rodReviews
  return { ...state, rodReviews, artifacts, facts: { ...state.facts, [partId]: { ...previous, [field]: entry } } }
}

function citationKey(rule: RuleEvidence): string {
  return JSON.stringify([
    rule.libraryId,
    rule.documentId,
    rule.version,
    rule.location,
    rule.quote,
    rule.role,
    rule.ruleKey,
    rule.partName,
    rule.partId,
    rule.reviewRevision,
    rule.cardKind,
    rule.drawingNumber,
    rule.drawingRevision,
    Object.entries(rule.when || {}).sort(),
  ])
}

function assess(state: CardWorkflow, partId: string, kind: CardKind, rules: RuleEvidence[]) {
  const part = getPart(state, partId)
  if (!part.cardKinds.includes(kind)) throw new Error('此卡型未纳入当前部件范围')
  const facts = own(state.facts, partId) || {}
  const fact = (field: string): PartFact | undefined => {
    const confirmed = own(facts, field)
    if (confirmed) return confirmed
    const identity = identityFields.find((key) => key === field)
    return identity ? { value: part[identity], source: part.source } : undefined
  }
  const value = (field: string) => fact(field)?.value
  const fields = new Set<string>([
    ...identityFields,
    ...part.requiredFields,
    ...(part.requiredFieldsByCard?.[kind] || []),
    ...(isRod(part.name, kind) ? rodFields : []),
  ])
  const issues: string[] = []
  const rodReview = isRod(part.name, kind) ? state.rodReviews?.[part.id] : undefined
  if (isRod(part.name, kind) && (!rodReview?.signature || rodReview.binding !== rodBinding(state, part)))
    issues.push('请对照本件图纸和当前对话挂载库核对活塞杆字段。')
  if (!state.selectedLibraryIds.length) issues.push('请先选择本次使用的知识库')

  const candidates = rules.filter(
    (rule) =>
      rule.enabled === true &&
      !(
        rule.role === 'process' &&
        rule.partId !== undefined &&
        (!present(rule.drawingNumber) || !present(rule.drawingRevision))
      ) &&
      (rule.partId === undefined || rule.partId === part.id) &&
      state.selectedLibraryIds.includes(rule.libraryId) &&
      rule.cardKind === kind &&
      (rule.role === 'process' || rule.role === 'format') &&
      (rule.partName === value('name') || (rule.role === 'format' && rule.partName === '*')) &&
      (!rule.drawingNumber || rule.drawingNumber === value('drawingNumber')) &&
      (!rule.drawingRevision || rule.drawingRevision === value('drawingRevision')) &&
      [rule.documentId, rule.version, rule.location, rule.quote, rule.ruleKey].every(present),
  )

  const applicable = candidates.filter((rule) => {
    const conditions = Object.entries(rule.when || {})
    if (conditions.some(([key, expected]) => !present(key) || !present(expected))) return false
    // A condition contradicted by a known fact excludes the rule without asking for its other fields.
    if (conditions.some(([key, expected]) => present(value(key)) && value(key) !== expected)) return false
    return true
  })
  // Track even currently nonmatching conditions: changing that fact may activate another rule.
  const dependencies = new Set(fields)
  for (const candidate of candidates) for (const key of Object.keys(candidate.when || {})) dependencies.add(key)
  for (const rule of applicable) for (const key of Object.keys(rule.when || {})) fields.add(key)
  const missingFields = [...fields].filter((field) => !present(value(field)))
  const exact = applicable.filter((rule) =>
    Object.entries(rule.when || {}).every(([key, expected]) => value(key) === expected),
  )
  const keyed = new Map(exact.map((rule) => [citationKey(rule), rule]))
  const citationKeys = [...keyed.keys()].sort()
  const citations = citationKeys.map((key) => keyed.get(key)!)
  for (const [role, label] of [
    ['process', '工艺'],
    ['format', '格式'],
  ] as const) {
    if (!citations.some((rule) => rule.role === role)) issues.push('缺少适用于本件及卡型的有效' + label + '依据')
  }
  for (const key of part.requiredRuleKeys?.[kind] || []) {
    if (!citations.some((rule) => rule.ruleKey === key)) issues.push('缺少必需规则：' + key)
  }
  const clauses = new Map<string, Set<string>>()
  for (const rule of citations) {
    const key = JSON.stringify([rule.role, rule.ruleKey])
    const texts = clauses.get(key) || new Set<string>()
    texts.add(rule.quote.trim())
    clauses.set(key, texts)
  }
  for (const [key, texts] of clauses) {
    if (texts.size > 1) issues.push('规则依据冲突，需核对适用性：' + JSON.parse(key)[1])
  }
  const fieldNames = [...dependencies].sort()
  const epochs = distinct(citations.map((rule) => rule.libraryId))
    .sort()
    .map((id) => [id, own(state.libraryEpochs || {}, id) || 0])
  const inputKey = JSON.stringify([
    partId,
    kind,
    fieldNames.map((key) => [key, value(key), fact(key)?.source, fact(key)?.revision]),
    citationKeys,
    epochs,
    ...(isRod(part.name, kind) ? [rodReview?.signature, rodReview?.notes] : []),
  ])
  return { missingFields, issues, citations, inputKey, fieldNames }
}

export function evaluateCard(
  state: CardWorkflow,
  partId: string,
  kind: CardKind,
  rules: RuleEvidence[],
): CardEvaluation {
  const { missingFields, issues, citations, inputKey } = assess(state, partId, kind, rules)
  const artifact = state.artifacts[cardId(partId, kind)]
  const artifactId =
    !missingFields.length && !issues.length && artifact?.inputKey === inputKey ? artifact.id : undefined
  const status = missingFields.length
    ? 'needs_input'
    : issues.length
      ? 'blocked'
      : artifactId
        ? 'card_ready'
        : 'eligible'
  return { status, missingFields, issues, citations, inputKey, artifactId }
}

export function recordArtifact(
  state: CardWorkflow,
  partId: string,
  kind: CardKind,
  rules: RuleEvidence[],
  artifactId: string,
  inputKey: string,
): CardWorkflow {
  const evaluation = assess(state, partId, kind, rules)
  if (
    !present(artifactId) ||
    evaluation.inputKey !== inputKey ||
    evaluation.issues.length ||
    evaluation.missingFields.length
  ) {
    throw new Error('制品未生成、输入已变化或依据不齐，不能登记')
  }
  const key = cardId(partId, kind)
  if (Object.entries(state.artifacts).some(([other, item]) => other !== key && item.id === artifactId)) {
    throw new Error('同一制品不能登记给不同任务')
  }
  const libraries = distinct(evaluation.citations.map((rule) => rule.libraryId))
  const artifact = { id: artifactId, inputKey, fields: evaluation.fieldNames, libraries }
  return { ...state, artifacts: { ...state.artifacts, [key]: artifact } }
}

export function canAssemble(state: CardWorkflow, rules: RuleEvidence[]): boolean {
  return (
    state.parts.length > 0 &&
    state.parts.every(
      (part) =>
        part.cardKinds.length > 0 &&
        part.cardKinds.every((kind) => evaluateCard(state, part.id, kind, rules).status === 'card_ready'),
    )
  )
}
