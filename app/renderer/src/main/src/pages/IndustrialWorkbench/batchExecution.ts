import { evaluateCard, recordArtifact } from './cardWorkflow'
import type { CardKind, PartSpec } from './cardWorkflow'
import { reviewedKey, routeIssue, verifySources } from './cardRecords'
import type { CardRecord, ReviewedRule, SourceEntry } from './cardRecords'
import type { WorkSession } from './sessionData'
import { checkRodReview, isRod } from './rodEvidence'
import { hardnessIssue } from './rodOperation'

export interface BatchTask {
  part: PartSpec
  kind: CardKind
}
export interface BatchHold extends BatchTask {
  fields: string[]
  issues: string[]
}
interface Ports {
  search: (library: string, keyword: string) => Promise<SourceEntry[]>
  persist: (session: WorkSession) => Promise<void>
  nextId: () => string
  reuse?: (session: WorkSession, task: BatchTask, lookup: Ports['search']) => Promise<ReviewedRule[]>
  progress?: (current: number, total: number, task: BatchTask) => void
}

export async function advanceBatch(initial: WorkSession, tasks: BatchTask[], ports: Ports) {
  if (!initial.flow) throw new Error('请先确认本批制卡范围。')
  let session = initial
  const held: BatchHold[] = []
  let created = 0,
    existing = 0
  let sourceChanged = false
  const queries = new Map<string, Promise<SourceEntry[]>>()
  const lookup: Ports['search'] = (id, query) => {
    const key = JSON.stringify([id, query])
    if (!queries.has(key)) queries.set(key, ports.search(id, query))
    return queries.get(key)!
  }
  for (const [index, task] of tasks.entries()) {
    const { part, kind } = task
    ports.progress?.(index + 1, tasks.length, task)
    const route = session.candidates.find((c) => c.id === part.id)?.requiredRuleKeys?.[kind] || []
    const evaluate = async () => {
      const scoped = session.rules.filter(
        (r) => r.partId === part.id && r.cardKind === kind && session.libraryIds.includes(r.libraryId),
      )
      const check = await verifySources(scoped, lookup)
      const verified = scoped.filter((r) => check.valid.has(reviewedKey(r)))
      const ev = evaluateCard(session.flow!, part.id, kind, verified)
      const rules = ev.citations as ReviewedRule[]
      return { check, verified, ev, rules, routeWarning: routeIssue(route, rules) }
    }
    let evaluation = await evaluate()
    if (
      ports.reuse &&
      !evaluation.check.notes.length &&
      !evaluation.ev.missingFields.length &&
      (evaluation.ev.issues.length || evaluation.routeWarning)
    ) {
      let candidates: ReviewedRule[] = []
      try {
        candidates = await ports.reuse(session, task, lookup)
      } catch (error) {
        held.push({
          ...task,
          fields: [],
          issues: ['旧批次依据复查失败：' + (error instanceof Error ? error.message : String(error))],
        })
        continue
      }
      const existing = session.rules
      const identity = (r: ReviewedRule) =>
        JSON.stringify([
          r.partId,
          r.cardKind,
          r.role,
          r.ruleKey,
          r.libraryId,
          r.documentId,
          r.entryId,
          r.version,
          r.location,
        ])
      const ids = new Set(existing.map(identity))
      const additions = candidates.filter(
        (r) =>
          r.partId === part.id &&
          r.cardKind === kind &&
          session.libraryIds.includes(r.libraryId) &&
          !ids.has(identity(r)),
      )
      if (additions.length) {
        const check = await verifySources(additions, lookup)
        const verified = additions.filter((r) => check.valid.has(reviewedKey(r)))
        if (verified.length) {
          const next = { ...session, updated: Date.now(), rules: [...existing, ...verified] }
          await ports.persist(next)
          session = next
          evaluation = await evaluate()
        }
      }
    }
    const { check, verified, ev, rules, routeWarning } = evaluation
    if (check.notes.length) sourceChanged = true
    const issues = [...check.notes, ...ev.issues, ...(routeWarning ? [routeWarning] : [])]
    if (isRod(part.name, kind) && session.flow!.rodReviews?.[part.id]?.signature) {
      const heat = hardnessIssue(rules, session.flow!.facts[part.id]?.['调质硬度']?.value || '')
      if (heat) issues.push(heat)
      try {
        await checkRodReview(part, session.flow!, lookup)
      } catch (e) {
        issues.push(e instanceof Error ? e.message : String(e))
      }
    }
    if (ev.missingFields.length || issues.length) {
      held.push({ ...task, fields: ev.missingFields, issues })
      continue
    }
    if (ev.artifactId && session.records[ev.artifactId]?.inputKey === ev.inputKey) {
      existing++
      continue
    }
    const record: CardRecord = {
      id: ports.nextId(),
      createdAt: new Date().toISOString(),
      ...task,
      inputKey: ev.inputKey,
      facts: session.flow!.facts[part.id] || {},
      rules,
      operationOrder: [...route],
    }
    const next = {
      ...session,
      updated: Date.now(),
      records: { ...session.records, [record.id]: record },
      flow: recordArtifact(session.flow!, part.id, kind, verified, record.id, ev.inputKey),
    }
    await ports.persist(next)
    session = next
    created++
  }
  return { session, held, created, existing, sourceChanged }
}
