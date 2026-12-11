import { evaluateCard } from './cardWorkflow'
import type { CardKind } from './cardWorkflow'
import type { ReviewedRule, SourceEntry } from './cardRecords'
import { reviewedKey, routeIssue } from './cardRecords'
import type { WorkSession } from './sessionData'

export interface BatchLookup {
  partId: string
  kind?: CardKind
  query: string
  entries: SourceEntry[]
  errors?: string[]
  libraryIds?: string[]
}
export interface BatchReviewOptions {
  lookups?: BatchLookup[]
  verifiedRules?: ReviewedRule[]
  sourceIssues?: string[]
  libraryNames?: Record<string, string>
  generatedAt?: string
}
const kinds: Record<CardKind, string> = { machining: '机加工卡', assembly: '装配卡' }
const fieldNames: Record<string, string> = {
  name: '部件名',
  source: '图面出处',
  drawingNumber: '图号',
  drawingRevision: '图纸修订',
}
const text = (raw: unknown) =>
  String(raw ?? '')
    .trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/([\\`*_\[\]#|!])/g, '\\$1')
    .replace(/\s+/g, ' ') || '未提供'
const line = (name: string, value: unknown) => '- ' + text(name) + '：' + text(value)

/** 导出核对时所见的数据；不在出表时自行检索、批准条目或生成制品。 */
export function buildBatchReviewSheet(session: WorkSession, options: BatchReviewOptions = {}): string {
  const verified = options.verifiedRules || []
  const verifiedKeys = new Set(verified.map(reviewedKey))
  const out = [
    '# 本批核对单（不是正式工艺卡）',
    '',
    '用于交接图纸事实、知识命中及尚缺的依据。检索命中不是规则批准，保存本文件不代表成卡、工程批准或整套 PDF 已输出。',
    '',
    line('核对时间', options.generatedAt || new Date().toISOString()),
    line('批次标识', session.id),
    line('场景', session.scene),
    line('场景修订', session.sceneRevision),
    line('范围', session.flow ? '已核定本批范围' : '尚未核定；以下为候选，不代表应制卡'),
    line(
      '选用知识库',
      session.libraryIds
        .map((id) => (options.libraryNames?.[id] ? options.libraryNames[id] + '（' + id + '）' : id))
        .join('、') || '未选择',
    ),
    line(
      '来源复核',
      options.verifiedRules ? '列出本次复核状态；不替代工程审核' : '本次未提供库原文复核结果，不判定历史卡有效',
    ),
    '',
    '## 图纸来源',
    '',
    ...session.drawings.map((d) => line(d.name, d.result)),
  ]
  if (!session.drawings.length) out.push('尚未导入图纸。')
  for (const note of options.sourceIssues || []) out.push(line('复核异常', note))
  out.push('', '## 逐件核对', '')
  if (!session.candidates.length) out.push('没有候选件。')
  for (const [index, candidate] of session.candidates.entries()) {
    const part = session.flow?.parts.find((p) => p.id === candidate.id)
    const facts = session.flow?.facts[candidate.id] || {}
    out.push(
      '### ' + (index + 1) + '. ' + text(facts.name?.value || candidate.name),
      '',
      line('实例', candidate.id),
      line('图号', facts.drawingNumber?.value || candidate.drawingNumber),
      line('图纸修订', facts.drawingRevision?.value || candidate.drawingRevision),
      line('图面出处', facts.source?.value || candidate.source),
      line('拟制卡类型', candidate.cardKinds.map((k) => kinds[k]).join('、') || '待核定，不按部件名称推断'),
    )
    if (candidate.excluded) {
      out.push(line(session.flow ? '已排除，理由' : '拟排除，理由', candidate.reason), '')
      continue
    }
    if (!session.libraryIds.length) out.push('- 本批尚未选择知识库，未执行基于规范的制卡放行。')
    out.push('', '**已确认事实及来源**', '')
    for (const [key, fact] of Object.entries(facts))
      out.push(line(fieldNames[key] || key, fact.value + '；出处：' + fact.source))
    const rodReview = session.flow?.rodReviews?.[candidate.id]
    if (rodReview) {
      out.push('', '**活塞杆字段核对记录（核对当时的快照）**', '')
      for (const [key, item] of Object.entries(rodReview.originals))
        out.push(line(key + '图纸原标', item.value + '；' + item.source))
      for (const h of rodReview.evidence.filter((h) => session.libraryIds.includes(h.library)))
        out.push(line(h.field + '库内依据', h.title + ' / ' + h.library + ' / ' + h.entry + '；' + h.text))
      for (const [key, note] of Object.entries(rodReview.notes)) out.push(line(key + '差异裁决', note))
    }
    if (!Object.keys(facts).length) out.push('尚无单件补录或逐件核准的事实。')
    for (const kind of part?.cardKinds || candidate.cardKinds) {
      out.push('', '#### ' + kinds[kind], '')
      const route = candidate.requiredRuleKeys?.[kind] || []
      out.push(line('本卡拟用工序顺序', route.join(' → ') || '待据完整路线核定'))
      if (part && session.flow) {
        const evaluation = evaluateCard(session.flow, part.id, kind, verified)
        const owned = session.rules.filter((r) => r.partId === part.id && r.cardKind === kind)
        const stale = owned.some((r) => session.libraryIds.includes(r.libraryId) && !verifiedKeys.has(reviewedKey(r)))
        const issues = [...evaluation.issues]
        const routeProblem = routeIssue(route, evaluation.citations as ReviewedRule[])
        if (routeProblem) issues.push(routeProblem)
        if (stale) issues.push('有已登记依据未通过本次所选库原文复核。')
        const actual = evaluation.artifactId && session.records[evaluation.artifactId]
        const saved =
          !!actual && actual.inputKey === evaluation.inputKey && !issues.length && !evaluation.missingFields.length
        const status = saved
          ? '本机已保存单件制品，待工程审核'
          : evaluation.missingFields.length
            ? '等待补录本件事实'
            : issues.length
              ? '待核工艺或格式依据'
              : '核对条件已具备，尚未保存单件制品'
        out.push(line('核对状态', status))
        if (saved) out.push(line('本机制品编号', evaluation.artifactId))
        if (evaluation.missingFields.length)
          out.push(line('待补字段', evaluation.missingFields.map((k) => fieldNames[k] || k).join('、')))
        for (const issue of new Set(issues)) out.push(line('待处理', issue))
        out.push('', '**已登记的人工核准引文**', '')
        for (const r of owned) {
          const status = !session.libraryIds.includes(r.libraryId)
            ? '不在本批选库，不采用'
            : verifiedKeys.has(reviewedKey(r))
              ? '本次原文复核相符'
              : '本次未确认现行有效'
          out.push(
            line(
              r.role === 'process' ? '工艺' : '格式',
              r.ruleKey +
                ' · ' +
                r.documentId +
                ' / ' +
                r.version +
                ' / ' +
                r.location +
                ' · 库 ' +
                r.libraryId +
                ' / 条目 ' +
                r.entryId +
                '；' +
                status,
            ),
            line('引用原文', r.quote),
          )
        }
        if (!owned.length) out.push('无已核准引文。')
      } else out.push(line('核对状态', '尚未确认本件制卡范围。'))
    }
    out.push('', '**库内检索候选（非已核准依据）**', '')
    const lookups = (options.lookups || []).filter((l) => l.partId === candidate.id)
    if (!lookups.length) out.push('没有本件的检索快照；不等同于库中没有依据。')
    for (const hit of lookups) {
      out.push(
        line(
          '查询',
          hit.query +
            (hit.kind ? ' · ' + kinds[hit.kind] : '') +
            ' · ' +
            (hit.libraryIds || session.libraryIds).join('、'),
        ),
      )
      const rows = hit.entries.filter((e) => session.libraryIds.includes(e.libraryId))
      if (!rows.length) out.push('- 本次没有可列的所选库候选；检索失败与零命中请结合下方提示区分。')
      for (const row of rows)
        out.push(
          line(
            '候选',
            row.title +
              ' · 库 ' +
              row.libraryId +
              ' / 条目 ' +
              row.id +
              ' / ' +
              (row.page ? '第 ' + row.page + ' 页' : '页码未提供'),
          ),
          line('候选摘录', row.text.length > 320 ? row.text.slice(0, 320) + '…（节选）' : row.text),
        )
      for (const e of hit.errors || []) out.push(line('查询异常', e))
      if (rows.length < hit.entries.length) out.push('- 非本批所选库的结果已排除，不用于决策。')
    }
    out.push('')
  }
  return out.join('\n') + '\n'
}
