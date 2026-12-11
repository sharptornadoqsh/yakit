import { evaluateCard, type CardKind, type PartSpec } from './cardWorkflow'
import { verifySources, type ReviewedRule, type SourceEntry } from './cardRecords'
import type { WorkSession } from './sessionData'

type Values = Record<string, { value: string }>
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const sorted = (v: string[]) => [...v].sort()
function factsOf(part: PartSpec, facts: Values) {
  const values: Record<string, string> = {
    name: part.name,
    drawingNumber: part.drawingNumber,
    drawingRevision: part.drawingRevision,
    ...Object.fromEntries(Object.entries(facts).map(([key, item]) => [key, item.value])),
  }
  return sorted(Object.keys(values)).map((key) => [key, values[key]])
}

/** 只重用已绑定且可回查的规范。工时结果、插图、现场事实和旧制品都不传入新批次。 */
export async function reusableRules(
  current: WorkSession,
  history: WorkSession[],
  part: PartSpec,
  kind: CardKind,
  search: (libraryId: string, query: string) => Promise<SourceEntry[]>,
): Promise<ReviewedRule[]> {
  const flow = current.flow
  const facts = flow?.facts[part.id] || {}
  const revision = facts.drawingRevision?.value || part.drawingRevision
  const route = current.candidates.find((c) => c.id === part.id)?.requiredRuleKeys?.[kind]
  if (!flow || !current.sceneRevision || current.reuseReviewed === false || !revision?.trim() || !route?.length)
    return []
  if (current.rules.some((r) => r.partId === part.id && r.cardKind === kind)) return []
  if (current.libraryIds.some((id) => (flow.libraryEpochs?.[id] || 0) > 0)) return []
  const values = factsOf(part, facts)
  const choices = new Map<string, ReviewedRule[]>()
  for (const previous of history) {
    if (
      previous.id === current.id ||
      !previous.flow ||
      previous.scene !== current.scene ||
      previous.sceneRevision !== current.sceneRevision ||
      !same(sorted(previous.libraryIds), sorted(current.libraryIds))
    )
      continue
    for (const record of Object.values(previous.records)) {
      if (
        record.kind !== kind ||
        !same(route, record.operationOrder) ||
        !same(values, factsOf(record.part, record.facts))
      )
        continue
      const prevPart = previous.flow.parts.find((p) => p.id === record.part.id && p.cardKinds.includes(kind))
      if (!prevPart || evaluateCard(previous.flow, prevPart.id, kind, previous.rules).artifactId !== record.id) continue
      const references = record.rules.filter(
        (r) =>
          r.enabled &&
          r.partId === prevPart.id &&
          r.drawingNumber === part.drawingNumber &&
          r.drawingRevision === revision &&
          current.libraryIds.includes(r.libraryId) &&
          r.cardKind === kind &&
          !r.image &&
          !r.operation?.machine &&
          !r.operation?.labor &&
          !r.operation?.outside &&
          !r.operation?.drawingCheck &&
          !r.time?.value &&
          (r.role === 'format' || (r.time?.mode === 'not_applicable' && r.sketch?.mode === 'not_applicable')),
      )
      if (!references.length || references.length !== record.rules.length) continue
      const rebound = references.map((r) => ({ ...r, partId: part.id }))
      const signature = sorted(
        rebound.map(({ partId: _part, reviewRevision: _review, ...rule }) => JSON.stringify(rule)),
      )
      choices.set(JSON.stringify(signature), rebound)
    }
  }
  // 不替工程人员在两套曾被采用的互异依据之间择一。
  if (choices.size !== 1) return []
  const rules = [...choices.values()][0]
  const check = await verifySources(rules, search)
  return check.notes.length ? [] : rules
}
