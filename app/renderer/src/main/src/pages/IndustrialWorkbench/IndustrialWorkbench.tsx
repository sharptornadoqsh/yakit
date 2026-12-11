import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { canAssemble, createWorkflow, evaluateCard, selectLibraries, setPartFact } from './cardWorkflow'
import type { CardKind, PartSpec } from './cardWorkflow'
import {
  downloadRecord,
  downloadText,
  routeIssue,
  reviewedKey,
  verifySources,
  type CardRecord,
  type ReviewedRule,
  type SourceEntry,
} from './cardRecords'
import { askKnowledge, extractLibrary, listLibraries, searchLibraryEntries, openModelSettings } from './engineAdapter'
import {
  identifyDrawing,
  drawingSourceRef,
  applyConfirmedDrawingFacts,
  type PendingDrawingFacts,
} from './documentAdapter'
import { advanceBatch, type BatchHold } from './batchExecution'
import { reusableRules } from './reviewedReuse'
import { buildBatchReviewSheet, type BatchLookup } from './batchReviewSheet'
import { freshSession, newCandidate, newId, readSessions, saveSession, withUpdatedTime } from './sessionData'
import type { Candidate, WorkAction, WorkEvent, WorkMessage, WorkSession } from './sessionData'
import CardSheet from './CardSheet'
import FactDialog, { cardLabel } from './FactDialog'
import RodEvidenceDialog from './RodEvidenceDialog'
import { checkRodReview, isRod, rodBinding, rodFields, validateRodEdits } from './rodEvidence'
import RuleReview from './RuleReview'
import ScenarioTools from './ScenarioTools'
import KnowledgeTransfer from './KnowledgeTransfer'
import KnowledgeDependencies from './KnowledgeDependencies'
import KnowledgeSourceSelection from './KnowledgeSourcePicker'
import { getScenario, applyScenario, allowedCardKinds } from './scenarioCatalog'
import styles from './IndustrialWorkbench.module.scss'
import IndustrialChat from './IndustrialChat'
import { KnowledgeBrowser, ConnectionSettings } from './KnowledgeViews'
import { ExtractionHistory, JobCard, useExtractionHistory } from './ExtractionViews'

const splitFields = (text: string) => [
  ...new Set(
    text
      .split(/[,，;；、\n]/)
      .map((item) => item.trim())
      .filter(Boolean),
  ),
]
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))
const labelFor = { needs_input: '待补事实', blocked: '待有效依据', eligible: '可生成', card_ready: '卡片已保存' }
type Task = { part: PartSpec; kind: CardKind }
type FactCandidate = Candidate & { pendingFacts?: PendingDrawingFacts; factsConfirmed?: boolean }
type Dialog =
  | (Task & { type: 'rod' })
  | (Task & { type: 'fact'; fields: string[] })
  | (BatchHold & { type: 'hold' })
  | (Task & { type: 'rule'; entry: SourceEntry; related: SourceEntry[]; lookup: string })
const sessionName = (s: WorkSession) => s.drawings[0]?.name || '未命名批次'

function HoldDialog({ hold, onClose, onInspect }: { hold: BatchHold; onClose: () => void; onInspect: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    d?.showModal()
    return () => d?.close()
  }, [])
  return (
    <dialog ref={ref} className={styles.dialog} onCancel={onClose} aria-labelledby="industrial-hold-title">
      <small>本件等待核对，其他件已继续</small>
      <h2 id="industrial-hold-title">
        {hold.part.name} · {cardLabel[hold.kind]}
      </h2>
      <p>
        {hold.part.drawingNumber} · {hold.part.source}
      </p>
      <ul>
        {hold.issues.map((issue) => (
          <li key={issue}>{issue}</li>
        ))}
      </ul>
      <p>确认弹窗不会代替工艺依据。可查看本件的知识条目、补充资料，或稍后处理。</p>
      <footer className={styles.actions}>
        <button onClick={onClose}>稍后处理</button>
        <button className={styles.primary} onClick={onInspect}>
          定位到本件
        </button>
      </footer>
    </dialog>
  )
}

export default function IndustrialWorkbench() {
  const [view, setView] = useState<'chat' | 'knowledge' | 'history'>('chat')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const settingsDialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (!settingsOpen) return
    const dialog = settingsDialog.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [settingsOpen])
  const [binding, setBinding] = useState(false)
  const [showScope, setShowScope] = useState(false)
  const [showProgress, setShowProgress] = useState<boolean>()
  const [sideTab, setSideTab] = useState<'card' | 'extract'>('card')
  const [followed, setFollowed] = useState('')
  const jobs = useExtractionHistory()
  const followedJob = jobs.jobs.find((j) => j.id === followed) || jobs.jobs[0]
  const [extracting, setExtracting] = useState(false)
  const [extractProgress, setExtractProgress] = useState('')
  const [session, setSession] = useState<WorkSession>(freshSession)
  const progressVisible = view !== 'chat' || (showProgress ?? !!(session.drawings.length || session.flow || showScope))
  const current = useRef(session)
  const [history, setHistory] = useState<WorkSession[]>([])
  const [historyQuery, setHistoryQuery] = useState('')
  const filter = historyQuery.trim().toLocaleLowerCase()
  const matchingSessions = history.filter(
    (s) =>
      !filter ||
      [...s.drawings.map((d) => d.name), ...(s.messages || []).map((m) => m.text)].some((text) =>
        text.toLocaleLowerCase().includes(filter),
      ),
  )
  const [booted, setBooted] = useState(false)
  const [saved, setSaved] = useState('正在读取本机记录')
  const [busy, setBusy] = useState('')
  const lock = useRef(false)
  const [message, setMessage] = useState('')
  const configureChat = () => {
    void openModelSettings().catch((error) => setMessage('打开 Memfit 模型设置失败：' + errorText(error)))
  }
  const configureModels = () => (view === 'knowledge' ? setSettingsOpen(true) : configureChat())
  const [libraries, setLibraries] = useState<{ id: string; name: string }[]>([])
  const [libError, setLibError] = useState('')
  const [refreshEpoch, setRefreshEpoch] = useState(0)
  const [review, setReview] = useState<{ key: string; valid: Set<string>; notes: string[] }>({
    key: '',
    valid: new Set(),
    notes: [],
  })
  const [libName, setLibName] = useState('')
  const [buildMode, setBuildMode] = useState<'full' | 'knowledge'>('full')
  const [granularity, setGranularity] = useState<'Fine' | 'Medium' | 'Coarse'>('Medium')
  const [tags, setTags] = useState('')
  const [libraryFilter, setLibraryFilter] = useState('')
  const [browseId, setBrowseId] = useState('')
  const [extractionNote, setExtractionNote] = useState('')
  const kbPanel = useRef<HTMLDetailsElement>(null)
  const kbNameRef = useRef<HTMLInputElement>(null)
  const kbFileRef = useRef<HTMLInputElement>(null)
  const guideImport = () => {
    flushSync(() => {
      setView('knowledge')
      setBinding(false)
    })
    if (kbPanel.current) kbPanel.current.open = true
    kbNameRef.current?.focus()
  }
  const [libFiles, setLibFiles] = useState<File[]>([])
  const [fromCatalog, setFromCatalog] = useState(false)
  const [dialog, setDialog] = useState<Dialog>()
  const [found, setFound] = useState<{ part: string; kind: CardKind; entries: SourceEntry[]; query: string }>()
  const [autoLookup, setAutoLookup] = useState<{
    key: string
    rows: Record<string, { entries: SourceEntry[]; errors: string[] }>
  }>()
  const [keyword, setKeyword] = useState('')
  const [printed, setPrinted] = useState<CardRecord[]>([])
  const [scopeConfirmed, setScopeConfirmed] = useState(false)
  const [holds, setHolds] = useState<BatchHold[]>([])
  const writes = useRef(Promise.resolve())
  const seq = useRef(0)
  const openSession = (s: WorkSession) => {
    setShowProgress(undefined)
    setBinding(false)
    setShowScope(false)
    setSideTab('card')
    setView('chat')
    current.current = s
    setSession(s)
    setDialog(undefined)
    setFound(undefined)
    setPrinted([])
    setMessage('')
    setScopeConfirmed(false)
    setHolds([])
  }
  const commit = (next: WorkSession) => {
    const s = withUpdatedTime(next)
    current.current = s
    setSession(s)
    setHistory((old) => [s, ...old.filter((it) => it.id !== s.id)])
    setSaved('正在保存')
    const version = ++seq.current
    writes.current = writes.current
      .then(() => saveSession(s))
      .then(() => {
        if (version === seq.current) setSaved('已保存到本机')
      })
      .catch((err) => {
        if (version === seq.current) setSaved('本机保存失败：' + errorText(err))
      })
  }
  const addMessage = (message: Omit<WorkMessage, 'id' | 'at'>) => {
    const s = current.current
    commit({ ...s, messages: [...(s.messages || []), { ...message, id: newId(), at: new Date().toISOString() }] })
  }
  const addEvent = (stage: WorkEvent['stage'], state: WorkEvent['state'], title: string, detail?: string) => {
    const s = current.current
    commit({
      ...s,
      events: [...(s.events || []), { id: newId(), at: new Date().toISOString(), stage, state, title, detail }].slice(
        -300,
      ),
    })
  }
  const run = async (label: string, action: () => Promise<void>) => {
    if (lock.current) return
    lock.current = true
    setBusy(label)
    setMessage('')
    try {
      await action()
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      lock.current = false
      setBusy('')
    }
  }
  const refreshLibraries = useCallback(
    () =>
      Promise.resolve()
        .then(listLibraries)
        .then(
          (rows) => {
            setLibraries(rows)
            setLibError('')
          },
          (error) => {
            setLibraries([])
            setLibError('知识库服务未就绪：' + errorText(error))
          },
        )
        .finally(() => {
          setRefreshEpoch((n) => n + 1)
        }),
    [],
  )
  useEffect(() => {
    let live = true
    readSessions()
      .then((rows) => {
        if (!live) return
        setHistory(rows)
        if (rows.length) openSession(rows[0])
        setSaved(rows.length ? '已恢复本机批次' : '尚未建立批次')
        setBooted(true)
      })
      .catch((err) => {
        if (live) setSaved('读取本机批次失败：' + errorText(err))
      })
    void refreshLibraries()
    return () => {
      live = false
    }
  }, [refreshLibraries])
  const lookupKey =
    session.flow &&
    JSON.stringify([session.id, [...session.libraryIds].sort(), [...new Set(session.flow.parts.map((p) => p.name))]])
  const lookupGeneration = JSON.stringify([lookupKey, refreshEpoch])
  const autoFound = autoLookup?.key === lookupGeneration ? autoLookup.rows : {}
  const reviewKey = JSON.stringify([session.id, session.libraryIds, session.rules.map(reviewedKey), refreshEpoch])
  const usableRules = review.key === reviewKey ? session.rules.filter((r) => review.valid.has(reviewedKey(r))) : []
  useEffect(() => {
    let live = true
    const rules = current.current.rules.filter((r) => current.current.libraryIds.includes(r.libraryId))
    void verifySources(rules, searchLibraryEntries).then((result) => {
      if (live) setReview({ key: reviewKey, ...result })
    })
    return () => {
      live = false
    }
  }, [reviewKey])
  useEffect(() => {
    let live = true
    if (!lookupKey) return
    const [, ids, names]: [string, string[], string[]] = JSON.parse(lookupKey)
    if (!ids.length) return
    const queue = [...names]
    const worker = async () => {
      while (live && queue.length) {
        const name = queue.shift()!
        const entries: SourceEntry[] = []
        const errors: string[] = []
        for (const id of ids) {
          if (!live) return
          try {
            entries.push(...(await searchLibraryEntries(id, name)))
          } catch (e) {
            errors.push('库 ' + id + '：' + errorText(e))
          }
        }
        if (live)
          setAutoLookup((prev) => ({
            key: lookupGeneration,
            rows: { ...(prev?.key === lookupGeneration ? prev.rows : {}), [name]: { entries, errors } },
          }))
      }
    }
    void Promise.all([worker(), worker()])
    return () => {
      live = false
    }
  }, [lookupKey, lookupGeneration])
  const selectLib = (id: string) => {
    const s = current.current
    const ids = s.libraryIds.includes(id) ? s.libraryIds.filter((v) => v !== id) : [...s.libraryIds, id]
    commit({ ...s, libraryIds: ids, flow: s.flow && selectLibraries(s.flow, ids) })
    setFound(undefined)
    setPrinted([])
  }
  const addDrawings = (files: File[]) =>
    run('正在核对图纸标题栏', async () => {
      if (!files.length) return
      const docs: WorkSession['drawings'] = []
      const parts: FactCandidate[] = []
      for (const file of files) {
        try {
          const rows = await identifyDrawing(file)
          for (const row of rows) {
            const part = newCandidate()
            parts.push({
              ...part,
              name: row.name,
              drawingNumber: row.drawingNumber,
              source: drawingSourceRef(row),
              ...(row.drawingNotes ? { drawingNotes: row.drawingNotes } : {}),
              drawingRevision: row.revision || '',
              ...(row.facts?.length ? { pendingFacts: { partId: part.id, drawing: row }, factsConfirmed: false } : {}),
            })
          }
          const incomplete = rows.filter((r) => !r.name.trim() || !r.drawingNumber.trim()).length
          const prefix = /\.json$/i.test(file.name) ? '导入人工清单 ' : '读取图面候选 '
          docs.push({
            name: file.name,
            result: rows.length
              ? prefix + rows.length + ' 条，' + incomplete + ' 条缺图名或图号；须与全套图纸逐页核对。'
              : '未取得可信标题栏；请据原图补录。',
          })
        } catch (e) {
          docs.push({ name: file.name, result: errorText(e) })
        }
      }
      const s = current.current
      commit({ ...s, drawings: [...s.drawings, ...docs], candidates: [...s.candidates, ...parts] })
      const note = docs.map((d) => d.name + '：' + d.result).join('\n')
      addEvent('drawing', parts.length ? 'waiting' : 'failed', '附件核对结果', note)
      addMessage({ role: 'assistant', mode: 'workflow', text: note, actions: ['scope'] })
      setShowScope(true)
      setSideTab('card')
      setScopeConfirmed(false)
    })
  const setCandidate = (id: string, patch: Partial<FactCandidate>) => {
    setScopeConfirmed(false)
    const s = current.current
    const identityChanged = ['drawingRevision', 'source', 'drawingNumber', 'name'].some((key) =>
      Object.hasOwn(patch, key),
    )
    commit({
      ...s,
      candidates: s.candidates.map((c) =>
        c.id === id ? { ...c, ...(identityChanged ? { factsConfirmed: false } : {}), ...patch } : c,
      ),
    })
  }
  const confirmScope = () =>
    run('正在核定范围', async () => {
      const s = current.current
      if (!s.libraryIds.length) {
        if (!libraries.length) guideImport()
        throw new Error(
          libraries.length
            ? '本批还没有选择知识库。请在 @知识库 勾选要使用的实际库。'
            : '尚无本批可用的知识库。请先导入资料、完成萃取并回读，再勾选本批使用的库。',
        )
      }
      if (!s.scene || !s.drawings.length || !scopeConfirmed)
        throw new Error('请先选择场景、知识库、图纸，并核对本批范围。')
      if (s.libraryIds.some((id) => !libraries.some((lib) => lib.id === id)))
        throw new Error('部分已选知识库不可用，请刷新并重新选择。')
      if (
        s.candidates.some(
          (c) =>
            !c.name.trim() ||
            !c.source.trim() ||
            (c.excluded ? !c.reason.trim() : !c.drawingNumber.trim() || !c.cardKinds.length),
        )
      ) {
        throw new Error('请核对候选件名、图面出处；纳入件需图号和卡型，排除件需明确理由。')
      }
      const scenario = getScenario(s.scene)
      const parts = s.candidates.filter((c) => !c.excluded).map((part) => applyScenario(scenario, part))
      if (!parts.length) throw new Error('没有纳入制卡的部件。')
      let flow = createWorkflow(parts, s.libraryIds)
      for (const part of s.candidates as FactCandidate[]) {
        if (!part.excluded && part.pendingFacts && part.factsConfirmed)
          flow = applyConfirmedDrawingFacts(flow, part.id, part.pendingFacts, true)
      }
      const sceneRules = Object.fromEntries(
        parts.map((p) => [p.id, applyScenario(scenario, { ...p, requiredRuleKeys: {} }).requiredRuleKeys || {}]),
      )
      commit({ ...s, flow, sceneRules, sceneRevision: scenario.revision })
      addEvent('drawing', 'done', '已核定本批范围', parts.length + ' 个部件纳入本批。')
      await advanceCurrent()
    })
  const searchRules = (task: Task) =>
    run('正在检索所选知识库', async () => {
      setFound(undefined)
      const query = keyword.trim() || task.part.name
      const entries: SourceEntry[] = []
      const errors: string[] = []
      for (const id of current.current.libraryIds) {
        try {
          entries.push(...(await searchLibraryEntries(id, query)))
        } catch (e) {
          errors.push('库 ' + id + '：' + errorText(e))
        }
      }
      setFound({ part: task.part.id, kind: task.kind, entries, query })
      const s = current.current
      const nextLookup: BatchLookup = {
        partId: task.part.id,
        kind: task.kind,
        query,
        entries,
        errors,
        libraryIds: [...s.libraryIds],
      }
      commit({
        ...s,
        reviewLookups: [
          ...(s.reviewLookups || []).filter(
            (l) =>
              !(
                l.partId === nextLookup.partId &&
                l.kind === nextLookup.kind &&
                l.query === query &&
                JSON.stringify(l.libraryIds) === JSON.stringify(nextLookup.libraryIds)
              ),
          ),
          nextLookup,
        ],
      })
      setMessage(
        [
          entries.length
            ? '请按原件核对检索结果，不按相似度直接放行。'
            : '没有可用结果。可更换关键词，或先补充知识库资料。',
          ...errors,
        ].join('\n'),
      )
    })

  const advanceCurrent = async (only?: { partId: string; kind?: CardKind }, prompt = true) => {
    const initial = current.current
    if (!initial.flow) return
    const tasks = initial.flow.parts
      .flatMap((part) => part.cardKinds.map((kind) => ({ part, kind })))
      .filter(({ part, kind }) => !only || (part.id === only.partId && (!only.kind || kind === only.kind)))
    await writes.current
    const result = await advanceBatch(initial, tasks, {
      search: searchLibraryEntries,
      nextId: newId,
      reuse:
        initial.reuseReviewed !== false
          ? (s, task, lookup) => reusableRules(s, history, task.part, task.kind, lookup)
          : undefined,
      progress: (at, total, { part, kind }) => {
        const title = '正在执行 ' + at + ' / ' + total + '：' + part.name + ' · ' + cardLabel[kind]
        setBusy(title)
        addEvent('cards', 'running', title)
      },
      persist: async (next) => {
        await writes.current
        next = { ...next, messages: current.current.messages, events: current.current.events }
        await saveSession(next)
        current.current = next
        setSession(next)
        setHistory((old) => [next, ...old.filter((s) => s.id !== next.id)])
        setSaved('已保存到本机')
      },
    })
    setHolds((old) => [
      ...old.filter((hold) => !tasks.some((t) => t.part.id === hold.part.id && t.kind === hold.kind)),
      ...result.held,
    ])
    if (result.sourceChanged) setRefreshEpoch((n) => n + 1)
    const summary =
      '本次生成 ' +
      result.created +
      ' 张，复用本批已有卡 ' +
      result.existing +
      ' 张，待补或待核 ' +
      result.held.length +
      ' 张。未自动导出 PDF。'
    addEvent('cards', result.held.length ? 'waiting' : 'done', '本次执行已返回', summary)
    addMessage({
      role: 'assistant',
      mode: 'workflow',
      text: summary,
      actions: result.held.length ? ['tasks', 'review-sheet'] : ['tasks'],
    })
    setMessage(
      '本次生成 ' +
        result.created +
        ' 张，已有且有效 ' +
        result.existing +
        ' 张，待补或待核 ' +
        result.held.length +
        ' 张。未执行 PDF 导出。',
    )
    if (prompt) {
      const first = result.held.find((h) => h.fields.length) || result.held[0]
      if (first) {
        const rest = first.fields.filter((f) => !rodFields.includes(f))
        if (
          isRod(first.part.name, first.kind) &&
          !rest.length &&
          (first.fields.length || first.issues.some((i) => /挂载库|挂载知识库/.test(i)))
        )
          setDialog({ ...first, type: 'rod' })
        else
          setDialog(
            first.fields.length
              ? { ...first, fields: isRod(first.part.name, first.kind) ? rest : first.fields, type: 'fact' }
              : { ...first, type: 'hold' },
          )
      }
    }
  }
  const produce = (task: Task) => run('正在核验单卡', () => advanceCurrent({ partId: task.part.id, kind: task.kind }))
  const resumePart = (id: string) => run('正在继续本件', () => advanceCurrent({ partId: id }))
  const exportReviewSheet = () =>
    run('正在汇总本批核对单', async () => {
      const s = current.current
      const scoped = s.rules.filter((r) => s.libraryIds.includes(r.libraryId))
      const check = await verifySources(scoped, (id, query) =>
        Promise.resolve().then(() => searchLibraryEntries(id, query)),
      )
      const live: BatchLookup[] = (s.flow?.parts || []).flatMap((p) =>
        autoFound[p.name] ? [{ partId: p.id, query: p.name, libraryIds: [...s.libraryIds], ...autoFound[p.name] }] : [],
      )
      const sheet = buildBatchReviewSheet(s, {
        lookups: [...(s.reviewLookups || []), ...live],
        verifiedRules: scoped.filter((r) => check.valid.has(reviewedKey(r))),
        sourceIssues: check.notes,
        libraryNames: Object.fromEntries(libraries.map((l) => [l.id, l.name])),
      })
      downloadText(sessionName(s) + '-本批核对单.md', sheet)
      setMessage('已提交核对单下载；核对单不是正式工艺卡。')
    })
  const ensureCurrent = async (rows: CardRecord[]) => {
    const s = current.current
    const matching = s.rules.filter(
      (r) =>
        s.libraryIds.includes(r.libraryId) && rows.some((row) => r.partId === row.part.id && r.cardKind === row.kind),
    )
    const check = await verifySources(matching, searchLibraryEntries)
    for (const row of rows)
      if (s.flow && isRod(row.part.name, row.kind)) await checkRodReview(row.part, s.flow, searchLibraryEntries)
    if (current.current.id !== s.id || current.current.flow !== s.flow)
      throw new Error('核对期间批次或挂载库已变化，请重试。')
    const verified = matching.filter((r) => check.valid.has(reviewedKey(r)))
    if (
      check.notes.length ||
      !s.flow ||
      rows.some((row) => evaluateCard(s.flow!, row.part.id, row.kind, verified).artifactId !== row.id)
    ) {
      setRefreshEpoch((n) => n + 1)
      throw new Error(check.notes.join('\n') || '引用或工艺卡已变化，请先复核。')
    }
  }
  const printCards = (rows: CardRecord[]) =>
    run('正在准备打印文件', async () => {
      if (!rows.length) return
      await ensureCurrent(rows)
      flushSync(() => setPrinted(rows))
      try {
        const sheets = document.querySelectorAll('[data-industrial-sheets] article')
        if (sheets.length !== rows.length) throw new Error('打印页与本批制品数量不一致，已取消导出。')
        const images = Array.from(document.querySelectorAll<HTMLImageElement>('[data-industrial-sheets] img'))
        await Promise.all(images.map((img) => img.decode()))
        await document.fonts?.ready
        const bridge = (window as Window & { industrialDesktop?: { exportPdf?: () => Promise<boolean> } })
          .industrialDesktop
        if (bridge?.exportPdf) {
          const saved = await bridge.exportPdf()
          const note = saved ? 'PDF 已写入所选位置。' : '已取消保存 PDF。'
          setMessage(note)
          addEvent('pdf', saved ? 'done' : 'info', note, rows.length + ' 张卡')
        } else {
          window.print()
          setMessage('已关闭系统打印窗口；请在所选位置核对输出。')
        }
      } finally {
        setPrinted([])
      }
    })
  const tasks = (session.flow?.parts || []).flatMap((part) =>
    part.cardKinds.map((kind) => ({
      part,
      kind,
      ev: evaluateCard(session.flow!, part.id, kind, usableRules),
      stale: session.rules.some(
        (r) =>
          r.partId === part.id &&
          r.cardKind === kind &&
          session.libraryIds.includes(r.libraryId) &&
          !usableRules.includes(r),
      ),
    })),
  )
  const ready = tasks.flatMap(({ ev, stale }) =>
    !stale && ev.artifactId && session.records[ev.artifactId] ? [session.records[ev.artifactId]] : [],
  )
  const complete = !!session.flow && canAssemble(session.flow, usableRules) && ready.length === tasks.length
  const disabled = !booted || !!busy
  const pickScene = (id: string) => {
    const s = current.current
    if (s.flow) return
    const scene = getScenario(id)
    commit({
      ...s,
      scene: id,
      candidates: s.candidates.map((c) => ({
        ...c,
        cardKinds: c.cardKinds.filter((k) => allowedCardKinds(scene, c.name).includes(k)),
      })),
    })
    setScopeConfirmed(false)
  }
  const openAction = (target: WorkAction) => {
    if (target === 'knowledge') {
      guideImport()
      return
    }
    if (target === 'review-sheet') {
      void exportReviewSheet()
      return
    }
    if (target === 'binding') {
      setView('chat')
      setBinding(true)
      return
    }
    setSideTab('card')
    setShowProgress(true)
    setShowScope(target === 'scope')
    requestAnimationFrame(() => {
      const element = document.getElementById(target === 'scope' ? 'industrial-scope' : 'industrial-tasks')
      element?.scrollIntoView?.({ block: 'nearest' })
    })
  }
  const chatSend = (text: string, mode: 'question' | 'workflow', useModel: boolean) =>
    run(mode === 'question' ? '正在查本批知识库' : '正在核对任务输入', async () => {
      const s = current.current
      addMessage({
        role: 'user',
        mode,
        text,
        scene: s.scene,
        libraryIds: [...s.libraryIds],
        attachments: s.drawings.map((f) => f.name),
      })
      if (!s.libraryIds.length) {
        addMessage({
          role: 'assistant',
          mode: 'notice',
          text: '这条消息没有绑定知识库。先选择本批已有库；如没有资料，请先导入并萃取。',
          actions: ['binding', 'knowledge'],
        })
        return
      }
      if (mode === 'workflow') {
        if (!s.flow) {
          addMessage({
            role: 'assistant',
            mode: 'workflow',
            text: !s.drawings.length
              ? '尚未附上图纸。请用附件按钮选择 PDF 图纸或 JSON 清单。'
              : !s.scene
                ? '请先选工控场景，再核对候选件、卡型及排除理由。'
                : '范围尚未核定。请核对候选件、卡型、图面出处以及排除理由后执行。',
            actions: s.scene ? ['scope'] : ['binding', 'scope'],
          })
          openAction(s.scene ? 'scope' : 'binding')
          return
        }
        setSideTab('card')
        await advanceCurrent()
        return
      }
      try {
        const response = await askKnowledge(s.libraryIds, text, useModel)
        const sources = response.sources.filter((item) => s.libraryIds.includes(item.libraryId))
        const answer =
          response.mode === 'answer' &&
          useModel &&
          sources.length > 0 &&
          sources.length === response.sources.length &&
          !!response.answer?.trim()
        addMessage({
          role: 'assistant',
          mode: answer ? 'answer' : 'sources',
          text: answer
            ? response.answer
            : (sources.length
                ? '查到了所选库原文，未生成模型回答。请展开引文核对。'
                : '所选知识库没有返回可核对的原文。请换一个图号、部件名或规范关键词。') +
              (response.notice ? '\n' + response.notice : ''),
          sources,
          libraryIds: [...s.libraryIds],
          ...(answer && response.model ? { model: response.model } : {}),
          actions: ['knowledge', 'scope'],
        })
        addEvent(
          'rules',
          sources.length ? 'done' : 'waiting',
          '所选库问答已返回',
          '可核对的原文 ' + sources.length + ' 条。',
        )
      } catch {
        const hits: SourceEntry[] = []
        let failed = 0
        for (const id of s.libraryIds) {
          try {
            const rows = await searchLibraryEntries(id, text)
            hits.push(...rows.filter((r) => r.libraryId === id).slice(0, 4))
          } catch {
            failed++
          }
        }
        addMessage({
          role: 'assistant',
          mode: 'sources',
          text: hits.length
            ? '问答服务未完成，已改为读取所选库原文。'
            : failed
              ? '所选库查询失败。请检查引擎连接或进入知识库查看条目。'
              : '未找到可核对的原文，未生成回答。',
          sources: hits,
          libraryIds: [...s.libraryIds],
          actions: ['knowledge', 'binding'],
        })
        addEvent(
          'rules',
          hits.length ? 'waiting' : 'failed',
          '未取得可验证的模型回答',
          hits.length + ' 条可用原文，' + failed + ' 个库查询失败。',
        )
      }
    })
  const startExtract = async () => {
    if (extracting || !libFiles.length || !libName.trim()) return
    const name = libName.trim()
    setExtracting(true)
    setExtractionNote('')
    setExtractProgress('正在提交选中的资料…')
    setSideTab('extract')
    setFollowed('')
    try {
      await extractLibrary(name, libFiles, setExtractProgress, { buildMode, granularity, tags: splitFields(tags) })
      setExtractionNote('“' + name + '”的知识条目已完成萃取并回读。请在 @知识库 勾选它；入库不会自动选用于本批。')
      setLibFiles([])
      setFromCatalog(false)
      if (kbFileRef.current) kbFileRef.current.value = ''
      await refreshLibraries()
      setMessage('知识条目已写入。请从目录显式选择本批使用的库。')
    } catch (e) {
      setExtractionNote('萃取未完成：' + errorText(e))
    } finally {
      setExtractProgress('')
      setExtracting(false)
      jobs.refresh()
    }
  }
  return (
    <div className={styles.workspace} data-chat-wide={!progressVisible || undefined}>
      <div className={styles.topBar}>
        <strong>
          Memfit <span>工控工作台</span>
        </strong>
        <nav aria-label="主模块">
          <button
            aria-current={view === 'chat' ? 'page' : undefined}
            onClick={() => {
              setView('chat')
              setBinding(false)
            }}
          >
            AI 对话
          </button>
          <button
            aria-current={view === 'knowledge' || view === 'history' ? 'page' : undefined}
            onClick={() => {
              setView('knowledge')
              setBinding(false)
            }}
          >
            知识库
          </button>
          <button aria-haspopup="dialog" onClick={configureModels}>
            模型配置
          </button>
        </nav>
        <small>本机工作区</small>
      </div>
      <aside className={styles.rail}>
        <div className={styles.brand}>
          <small>NEW MEMFIT / 本地工作空间</small>
          <strong>工艺助手</strong>
        </div>
        <button
          disabled={disabled}
          onClick={() => {
            const s = freshSession()
            openSession(s)
            commit(s)
          }}
        >
          ＋ 新建批次
        </button>
        <nav className={styles.navGroup} aria-label="工作区">
          {(
            [
              ['chat', '对话与任务'],
              ['knowledge', '知识库管理'],
              ['history', '萃取历史'],
            ] as const
          ).map(([id, label]) => (
            <button
              type="button"
              key={id}
              aria-current={view === id ? 'page' : undefined}
              onClick={() => {
                setView(id)
                setBinding(false)
                if (id === 'history') setSideTab('extract')
              }}
            >
              {label}
            </button>
          ))}
          <button type="button" aria-haspopup="dialog" onClick={configureModels}>
            模型与连接
          </button>
          <button type="button" onClick={() => openAction('binding')}>
            工控工具与技能
          </button>
        </nav>
        {view === 'knowledge' || view === 'history' ? (
          <>
            <small>知识库列表</small>
            <input
              aria-label="搜索知识库名称"
              placeholder="搜索库名称"
              value={libraryFilter}
              onChange={(e) => setLibraryFilter(e.target.value)}
            />
            <div className={styles.railList}>
              {libraries
                .filter((l) => l.name.toLowerCase().includes(libraryFilter.toLowerCase()))
                .map((l) => (
                  <button
                    key={l.id}
                    aria-current={(browseId || libraries[0]?.id) === l.id}
                    onClick={() => {
                      setBrowseId(l.id)
                      setView('knowledge')
                    }}
                  >
                    {l.name}
                  </button>
                ))}
            </div>
            <button onClick={guideImport}>＋ 新建知识库</button>
          </>
        ) : (
          <>
            <small>会话历史</small>
            <input
              type="search"
              aria-label="搜索会话历史"
              placeholder="搜索图纸或对话内容"
              value={historyQuery}
              onChange={(e) => setHistoryQuery(e.target.value)}
            />
            <div className={styles.railList}>
              {filter && !matchingSessions.length && <small>没有匹配的会话</small>}
              {matchingSessions.map((s) => (
                <button
                  disabled={disabled}
                  key={s.id}
                  aria-current={s.id === session.id}
                  onClick={() => openSession(s)}
                >
                  {s.drawings[0]?.name ||
                    s.messages?.find((m) => m.role === 'user')?.text.slice(0, 32) ||
                    sessionName(s)}
                </button>
              ))}
            </div>
            <small>本机批次与原版会话分开保存。</small>
          </>
        )}
      </aside>
      <main className={styles.body}>
        <header className={styles.heading}>
          <div>
            <span className={styles.kicker}>
              工控 / {view === 'chat' ? '对话' : view === 'knowledge' ? '知识资料' : '历史'}
            </span>
            <h1>
              {view === 'chat'
                ? session.drawings.length
                  ? sessionName(session)
                  : '工艺对话'
                : view === 'knowledge'
                  ? '知识库管理'
                  : '萃取任务记录'}
            </h1>
          </div>
          <div className={styles.actions}>
            <span className={styles.badge}>{saved}</span>
            {view === 'chat' && (
              <button
                type="button"
                aria-expanded={progressVisible}
                aria-controls="industrial-progress"
                onClick={() => setShowProgress(!progressVisible)}
              >
                工艺进度
              </button>
            )}
            {view === 'knowledge' && (
              <button type="button" aria-haspopup="dialog" onClick={() => setSettingsOpen(true)}>
                配置嵌入模型
              </button>
            )}
            {view === 'chat' && (
              <button
                disabled={disabled || (!session.drawings.length && !session.candidates.length)}
                onClick={exportReviewSheet}
              >
                导出本批核对单
              </button>
            )}
          </div>
        </header>
        {(message || busy) && (
          <div className={styles.notice} role="status">
            {busy || message}
          </div>
        )}
        {view === 'chat' && (
          <>
            <IndustrialChat
              key={session.id}
              session={session}
              libraries={libraries}
              disabled={disabled}
              pickScene={pickScene}
              toggleLibrary={selectLib}
              attach={(files) => void addDrawings(files)}
              send={chatSend}
              action={openAction}
              configureModel={configureChat}
              setReuseReviewed={(reuseReviewed) => commit({ ...current.current, reuseReviewed })}
            />
            {!binding && libError && <p role="alert">{libError}</p>}
            {!binding && !libraries.length && !libError && (
              <div className={styles.chatGuide}>
                <small>本批还没有可选知识库。</small>
                <button onClick={guideImport}>打开资料导入与萃取</button>
              </div>
            )}
          </>
        )}
        {view === 'knowledge' && <KnowledgeBrowser libraries={libraries} browseId={browseId} choose={setBrowseId} />}
        {view === 'history' && (
          <ExtractionHistory
            data={jobs}
            onSelect={(j) => {
              setFollowed(j.id)
              setSideTab('extract')
            }}
            onImport={guideImport}
          />
        )}
        {(view === 'knowledge' || (view === 'chat' && binding)) && (
          <fieldset disabled={disabled} style={{ padding: 0, margin: 0, border: 0, minWidth: 0 }}>
            <section className={styles.panel}>
              <div className={styles.sectionHead}>
                <h2>{view === 'knowledge' ? '资料导入与本批选库' : '场景、工具与本批知识库'}</h2>
                {view === 'chat' && <button onClick={() => setBinding(false)}>关闭工具面板</button>}
                <span className={styles.badge}>{session.flow ? '范围已核定' : '准备中'}</span>
              </div>
              <ScenarioTools
                sceneId={session.scene}
                locked={!!session.flow}
                parts={session.candidates}
                onSelect={pickScene}
              />
              <div className={styles.sectionHead} style={{ marginTop: 15 }}>
                <strong>@知识库</strong>
                <button onClick={() => run('正在刷新知识库', refreshLibraries)}>刷新目录</button>
              </div>
              {libError && <p role="alert">{libError}</p>}
              {!libraries.length && !libError && (
                <div className={styles.notice}>
                  <strong>还没有可选知识库</strong>
                  <p>① 选择规范或工艺资料，填写库名，点击“开始萃取”。选择文件不等于已经入库。</p>
                  <p>② 等到条目回读成功，再在这里勾选本批实际使用的库。</p>
                  <button onClick={guideImport}>打开资料导入与萃取</button>
                </div>
              )}
              {!!libraries.length && !session.libraryIds.length && (
                <p>
                  引擎目录有 {libraries.length}{' '}
                  个库，本批尚未选库。请勾选一个或多个；已有库是否含适用资料，仍须实际检索。
                </p>
              )}
              <div className={styles.chips}>
                {libraries.map((lib) => (
                  <label key={lib.id}>
                    <input
                      type="checkbox"
                      checked={session.libraryIds.includes(lib.id)}
                      onChange={() => selectLib(lib.id)}
                    />
                    {lib.name}
                  </label>
                ))}
                {session.libraryIds
                  .filter((id) => !libraries.some((l) => l.id === id))
                  .map((id) => (
                    <button key={id} onClick={() => selectLib(id)}>
                      移除不可用引用 {id}
                    </button>
                  ))}
              </div>
              <p>
                本批已选：
                {session.libraryIds.length
                  ? session.libraryIds
                      .map((id) => libraries.find((l) => l.id === id)?.name || id + '（目录未确认）')
                      .join('、')
                  : '无'}
              </p>
              <details ref={kbPanel} className={styles.row} style={{ marginTop: 12 }}>
                <summary>知识库与知识萃取</summary>
                <p>导入规范、格式及适用工序的原文资料。萃取完成后仍需核对条目与原文。</p>
                <div className={styles.grid}>
                  <label>
                    构建模式
                    <select
                      value={buildMode}
                      disabled={extracting}
                      onChange={(e) => setBuildMode(e.target.value as typeof buildMode)}
                    >
                      <option value="full">完整萃取（分块、实体、关系与知识）</option>
                      <option value="knowledge">仅知识（不生成实体关系）</option>
                    </select>
                  </label>
                  <label>
                    标签（可选）
                    <input
                      value={tags}
                      disabled={extracting}
                      placeholder="逗号分隔"
                      onChange={(e) => setTags(e.target.value)}
                    />
                  </label>
                </div>
                <details>
                  <summary>高级选项</summary>
                  <label>
                    切片粒度
                    <select
                      disabled={extracting}
                      value={granularity}
                      onChange={(e) => setGranularity(e.target.value as typeof granularity)}
                    >
                      <option value="Fine">细</option>
                      <option value="Medium">中</option>
                      <option value="Coarse">粗</option>
                    </select>
                  </label>
                </details>
                <div className={styles.retrievalSettings}>
                  <div>
                    <strong>知识库检索 · Embedding</strong>
                    <p>自定义模型既为文档建立向量索引，也将提问转为向量，在本批所选库中查找相关原文。</p>
                  </div>
                  <button type="button" aria-haspopup="dialog" onClick={() => setSettingsOpen(true)}>
                    设置检索模型
                  </button>
                </div>
                <KnowledgeDependencies />
                <div className={styles.grid}>
                  <label>
                    知识库名称
                    <input
                      ref={kbNameRef}
                      disabled={extracting}
                      value={libName}
                      onChange={(e) => setLibName(e.target.value)}
                    />
                  </label>
                  <label>
                    资料文件
                    <input
                      ref={kbFileRef}
                      disabled={extracting}
                      type="file"
                      multiple
                      onChange={(e) => {
                        setLibFiles(Array.from(e.target.files || []))
                        setFromCatalog(false)
                      }}
                    />
                  </label>
                </div>
                {libFiles.length > 0 && (
                  <details>
                    <summary>
                      仅已选文件，尚未入库：{libFiles.length} 个 · {fromCatalog ? '目录已核验' : '手动选择'}
                    </summary>
                    <ul>
                      {libFiles.map((file, i) => (
                        <li key={i}>{file.name}</li>
                      ))}
                    </ul>
                  </details>
                )}
                <button disabled={extracting || !libName.trim() || !libFiles.length} onClick={startExtract}>
                  开始萃取
                </button>
                <p>
                  自定义索引会将所选文件片段发送至 Memfit
                  当前生成服务提取知识（完整模式还提取实体关系），并向绑定的向量服务发送待索引文本。显式选择引擎默认服务可能联网。
                </p>
                {extractionNote && <p>{extractionNote}</p>}
                <KnowledgeTransfer libraries={libraries} onImported={refreshLibraries} />
                <KnowledgeSourceSelection
                  disabled={!!busy || extracting}
                  onInvalidate={() => {
                    if (fromCatalog) {
                      setLibFiles([])
                      setFromCatalog(false)
                    }
                  }}
                  onConfirm={(files, sources) => {
                    setLibFiles(files)
                    setFromCatalog(true)
                    setMessage('已核验 ' + sources.length + ' 份来源，请确认后开始萃取。')
                  }}
                />
              </details>
              <label style={{ display: 'block', marginTop: 10 }}>
                <input
                  type="checkbox"
                  checked={session.reuseReviewed !== false}
                  onChange={(e) => commit({ ...session, reuseReviewed: e.target.checked })}
                />{' '}
                允许复用同图号、同修订、同事实及同场景版本已核准的规范引用
              </label>
              <small>逐次回查本批所选库；不复制旧批次的数值、图样或卡片。</small>
            </section>
          </fieldset>
        )}
      </main>
      <aside id="industrial-progress" className={styles.inspector} aria-label="任务进度" hidden={!progressVisible}>
        <div className={styles.inspectorHeader}>
          <span className={styles.kicker}>当前工作区</span>
          <h2>流程与进度</h2>
        </div>
        <div className={styles.tabStrip}>
          <button aria-pressed={sideTab === 'card'} onClick={() => setSideTab('card')}>
            工艺制卡
          </button>
          <button aria-pressed={sideTab === 'extract'} onClick={() => setSideTab('extract')}>
            知识萃取
          </button>
        </div>
        {sideTab === 'extract' ? (
          <>
            <p className={styles.railHint}>独立的知识库作业，按最新记录或所选历史任务展示。</p>
            {extractProgress && <p role="status">{extractProgress}</p>}
            {followedJob ? (
              <JobCard job={followedJob} onImport={guideImport} onRefresh={jobs.refresh} />
            ) : (
              <p className={styles.processCard}>{jobs.error || '尚无可跟踪的知识萃取任务。'}</p>
            )}
            <button onClick={() => setView('history')}>查看全部萃取记录</button>
          </>
        ) : (
          <fieldset disabled={disabled} className={styles.inspectorContent}>
            <div className={styles.stepStack}>
              {(
                [
                  [
                    'drawing',
                    '图纸与范围',
                    session.flow ? '已核定' : session.drawings.length ? '待核范围' : '等待附件',
                  ],
                  [
                    'rules',
                    '所选库规则',
                    session.libraryIds.length ? session.libraryIds.length + ' 个已选库' : '尚未选库',
                  ],
                  ['cards', '逐件制卡', ready.length + ' / ' + tasks.length + ' 张已就绪'],
                  ['pdf', '汇总 PDF', complete ? '可以导出' : '等待必需卡片'],
                ] as const
              ).map(([key, title, status], i) => {
                const events = (session.events || []).filter((e) => e.stage === key)
                return (
                  <details key={key} className={styles.processCard}>
                    <summary>
                      <span className={styles.stepNo}>{i + 1}</span>
                      <strong>{title}</strong>
                      <span className={styles.badge}>{status}</span>
                    </summary>
                    {events.length ? (
                      <ol>
                        {events.map((e) => (
                          <li key={e.id}>
                            <time>{new Date(e.at).toLocaleTimeString('zh-CN')}</time> · {e.title}
                            {e.detail && <p>{e.detail}</p>}
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p>本批尚无该阶段记录。</p>
                    )}
                  </details>
                )
              })}
            </div>
            <div className={styles.actions}>
              <button onClick={() => setShowScope((v) => !v)}>{showScope ? '收起范围核对' : '查看范围核对'}</button>
              {!session.libraryIds.length && <button onClick={() => openAction('binding')}>绑定知识资料</button>}
            </div>
            {(showScope || (session.candidates.length > 0 && !session.flow)) && (
              <section id="industrial-scope" className={styles.panel}>
                <div className={styles.sectionHead}>
                  <h2>图纸与制卡范围</h2>
                  <span>{session.candidates.length} 个候选</span>
                </div>
                {!session.flow && (
                  <label>
                    选择 PDF 图纸或 JSON 图纸清单
                    <input
                      type="file"
                      accept=".pdf,.json"
                      multiple
                      onChange={(e) => {
                        const files = Array.from(e.target.files || [])
                        e.target.value = ''
                        void addDrawings(files)
                      }}
                    />
                  </label>
                )}
                {session.drawings.map((d, i) => (
                  <p key={i}>
                    <strong>{d.name}</strong> · {d.result}
                  </p>
                ))}
                <div className={styles.list}>
                  {(session.candidates as FactCandidate[]).map((c, i) => (
                    <details key={c.id} className={styles.row}>
                      <summary>
                        {i + 1}. {c.name || '待填写部件名'} · {c.drawingNumber || '待核图号'} ·{' '}
                        {c.excluded
                          ? '排除：' + c.reason
                          : c.cardKinds.map((k) => cardLabel[k]).join('、') || '待选卡型'}
                      </summary>
                      <fieldset disabled={!!session.flow} style={{ border: 0, padding: 0 }}>
                        {c.pendingFacts && !c.excluded && (
                          <div className={styles.row}>
                            <h3>清单随附事实（未经核对不采用）</h3>
                            <ul>
                              {c.pendingFacts.drawing.facts?.map((fact, i) => (
                                <li key={i}>
                                  <strong>
                                    {fact.field}：{fact.value} {fact.unit}
                                  </strong>{' '}
                                  · 第 {fact.page} 页 {fact.location}
                                  <br />
                                  {fact.excerpt}
                                </li>
                              ))}
                            </ul>
                            <label style={{ display: 'block' }}>
                              <input
                                type="checkbox"
                                checked={!!c.factsConfirmed}
                                onChange={(e) => setCandidate(c.id, { factsConfirmed: e.target.checked })}
                              />{' '}
                              已逐条对照本件原图，采用以上事实及出处
                            </label>
                          </div>
                        )}
                        <div className={styles.grid}>
                          {(
                            [
                              ['name', '部件名称'],
                              ['drawingNumber', '图号'],
                              ['drawingRevision', '图纸修订（无证据留空）'],
                              ['source', '图纸名称、页码 / 区域'],
                            ] as const
                          ).map(([key, label]) => (
                            <label key={key}>
                              {label}
                              <input value={c[key]} onChange={(e) => setCandidate(c.id, { [key]: e.target.value })} />
                            </label>
                          ))}
                        </div>
                        <div className={styles.chips}>
                          <label>
                            <input
                              type="checkbox"
                              checked={c.excluded}
                              onChange={(e) => setCandidate(c.id, { excluded: e.target.checked })}
                            />
                            本批排除
                          </label>
                          {!c.excluded &&
                            allowedCardKinds(getScenario(session.scene), c.name).map((k) => (
                              <label key={k}>
                                <input
                                  type="checkbox"
                                  checked={c.cardKinds.includes(k)}
                                  onChange={() =>
                                    setCandidate(c.id, {
                                      cardKinds: c.cardKinds.includes(k)
                                        ? c.cardKinds.filter((x) => x !== k)
                                        : [...c.cardKinds, k],
                                    })
                                  }
                                />
                                {cardLabel[k]}
                              </label>
                            ))}
                        </div>
                        {c.excluded ? (
                          <label>
                            排除理由
                            <input value={c.reason} onChange={(e) => setCandidate(c.id, { reason: e.target.value })} />
                          </label>
                        ) : (
                          <>
                            <label>
                              据图需核对的其他字段（逗号分隔）
                              <input
                                defaultValue={c.requiredFields.join('，')}
                                onBlur={(e) => setCandidate(c.id, { requiredFields: splitFields(e.target.value) })}
                              />
                            </label>
                            {c.cardKinds.map((kind) => (
                              <label key={kind}>
                                {cardLabel[kind]}必需工序编号（依据完整路线填写，逗号分隔）
                                <input
                                  defaultValue={(c.requiredRuleKeys?.[kind] || []).join('，')}
                                  onBlur={(e) =>
                                    setCandidate(c.id, {
                                      requiredRuleKeys: { ...c.requiredRuleKeys, [kind]: splitFields(e.target.value) },
                                    })
                                  }
                                />
                              </label>
                            ))}
                          </>
                        )}
                      </fieldset>
                    </details>
                  ))}
                </div>
                {!session.flow && (
                  <>
                    <div className={styles.actions}>
                      <button
                        onClick={() => {
                          commit({ ...session, candidates: [...session.candidates, newCandidate()] })
                          setScopeConfirmed(false)
                        }}
                      >
                        据原图补录候选件
                      </button>
                    </div>
                    <div className={styles.actions}>
                      <label style={{ display: 'block' }}>
                        <input
                          type="checkbox"
                          checked={scopeConfirmed}
                          onChange={(e) => setScopeConfirmed(e.target.checked)}
                        />{' '}
                        已逐页核对候选、排除理由和卡型
                      </label>
                      <button className={styles.primary} disabled={!scopeConfirmed} onClick={confirmScope}>
                        确认范围并执行
                      </button>
                    </div>
                  </>
                )}
              </section>
            )}
            {session.flow && (
              <section id="industrial-tasks" className={styles.panel}>
                <div className={styles.sectionHead}>
                  <div>
                    <h2>单件任务</h2>
                    <p>
                      {ready.length} / {tasks.length} 张已生成 · 其他件待补时可以继续
                    </p>
                  </div>
                  <div className={styles.actions}>
                    <button className={styles.primary} onClick={() => run('正在执行本批', () => advanceCurrent())}>
                      一次执行本批
                    </button>
                    <button disabled={!complete} onClick={() => printCards(ready)}>
                      打印整套 / 另存 PDF
                    </button>
                  </div>
                </div>
                <label>
                  知识检索关键词（留空使用部件名）
                  <input value={keyword} onChange={(e) => setKeyword(e.target.value)} />
                </label>
                <div className={styles.list}>
                  {tasks.map(({ part, kind, ev, stale }) => {
                    const lookup = found?.part === part.id && found.kind === kind ? found : autoFound[part.name]
                    const route = session.candidates.find((c) => c.id === part.id)?.requiredRuleKeys?.[kind] || []
                    const routeWarning = routeIssue(route, ev.citations as ReviewedRule[])
                    return (
                      <article
                        className={styles.row}
                        key={part.id + ':' + kind}
                        id={'industrial-card-' + part.id + '-' + kind}
                        tabIndex={-1}
                      >
                        <div className={styles.sectionHead}>
                          <h3>
                            {part.name} · {cardLabel[kind]}
                          </h3>
                          <span className={styles.badge}>
                            {stale
                              ? '原文待复核'
                              : ev.status === 'eligible' && routeWarning
                                ? '待核路线'
                                : labelFor[ev.status]}
                          </span>
                        </div>
                        <p>
                          {part.drawingNumber} · {part.source}
                        </p>
                        {ev.missingFields.length > 0 && (
                          <p>
                            待补字段：
                            {ev.missingFields.map((v) => (v === 'drawingRevision' ? '图纸修订' : v)).join('、')}
                          </p>
                        )}
                        {stale && (
                          <p>
                            {review.key === reviewKey && review.notes.length
                              ? review.notes.join('；')
                              : '正在重新读取本批规则快照。'}
                          </p>
                        )}
                        {ev.status === 'eligible' && routeWarning && <p>{routeWarning}</p>}
                        {holds
                          .filter((h) => h.part.id === part.id && h.kind === kind && h.issues.length)
                          .map((h) => (
                            <details key="hold-note">
                              <summary>上次执行等待原因</summary>
                              <ul>
                                {h.issues.map((issue) => (
                                  <li key={issue}>{issue}</li>
                                ))}
                              </ul>
                            </details>
                          ))}
                        {ev.issues.map((issue) => (
                          <p key={issue}>{issue}</p>
                        ))}
                        <div className={styles.actions}>
                          <button onClick={() => searchRules({ part, kind })}>检索本批知识库</button>
                          {isRod(part.name, kind) && (
                            <button onClick={() => setDialog({ type: 'rod', part, kind })}>核对图纸与挂载库字段</button>
                          )}
                          {ev.missingFields.some((f) => !isRod(part.name, kind) || !rodFields.includes(f)) && (
                            <button
                              onClick={() =>
                                setDialog({
                                  type: 'fact',
                                  part,
                                  kind,
                                  fields: ev.missingFields.filter(
                                    (f) => !isRod(part.name, kind) || !rodFields.includes(f),
                                  ),
                                })
                              }
                            >
                              补录本件
                            </button>
                          )}
                          {ev.status === 'eligible' && !routeWarning && !stale && (
                            <button className={styles.primary} onClick={() => produce({ part, kind })}>
                              生成单件工艺卡
                            </button>
                          )}
                          {ev.artifactId && !stale && session.records[ev.artifactId] && (
                            <>
                              {isRod(part.name, kind) && (
                                <button
                                  className={styles.primary}
                                  onClick={() =>
                                    run('正在核对并导出可编辑工艺卡', async () => {
                                      const record = session.records[ev.artifactId!]
                                      const recheck = () => ensureCurrent([record])
                                      await recheck()
                                      const { downloadRodWorkbook } = await import('./rodWorkbook')
                                      await downloadRodWorkbook(record, recheck)
                                      setMessage('已提交本件 XLSX 下载，请按 A4 横向检查打印版。')
                                    })
                                  }
                                >
                                  导出可编辑工艺卡（XLSX）
                                </button>
                              )}
                              <button onClick={() => printCards([session.records[ev.artifactId!]])}>打印本卡</button>
                              <button
                                onClick={() =>
                                  run('正在核对并导出单卡', async () => {
                                    await ensureCurrent([session.records[ev.artifactId!]])
                                    downloadRecord(
                                      part.drawingNumber + '-' + cardLabel[kind] + '.json',
                                      session.records[ev.artifactId!],
                                    )
                                  })
                                }
                              >
                                导出卡片数据
                              </button>
                            </>
                          )}
                        </div>
                        <details className={styles.row}>
                          <summary>核对完整路线：{route.join('、') || '待原件确认'}</summary>
                          <form
                            onSubmit={(e) => {
                              e.preventDefault()
                              const fields = splitFields(String(new FormData(e.currentTarget).get('route') || ''))
                              const s = current.current
                              if (!s.flow) return
                              if (JSON.stringify(fields) === JSON.stringify(route)) {
                                void resumePart(part.id)
                                return
                              }
                              const replace = <T extends PartSpec>(p: T) =>
                                p.id === part.id
                                  ? { ...p, requiredRuleKeys: { ...p.requiredRuleKeys, [kind]: fields } }
                                  : p
                              commit({
                                ...s,
                                candidates: s.candidates.map(replace),
                                flow: {
                                  ...s.flow,
                                  parts: s.flow.parts.map((p) =>
                                    p.id === part.id
                                      ? {
                                          ...p,
                                          requiredRuleKeys: {
                                            ...p.requiredRuleKeys,
                                            [kind]: [
                                              ...new Set([...fields, ...(s.sceneRules?.[part.id]?.[kind] || [])]),
                                            ],
                                          },
                                        }
                                      : p,
                                  ),
                                  artifacts: Object.fromEntries(
                                    Object.entries(s.flow.artifacts).filter(
                                      ([key]) => key !== JSON.stringify([part.id, kind]),
                                    ),
                                  ),
                                },
                              })
                              void resumePart(part.id)
                            }}
                          >
                            <label>
                              本卡必须齐备的全部工序编号（依据原件核定）
                              <input required name="route" defaultValue={route.join('，')} />
                            </label>
                            <button>登记路线编号</button>
                          </form>
                        </details>
                        <details className={styles.row}>
                          <summary>
                            {lookup ? '知识检索 · ' + lookup.entries.length + ' 条候选' : '正在检索所选知识库'}
                          </summary>
                          {lookup && 'errors' in lookup && lookup.errors.map((err) => <p key={err}>{err}</p>)}
                          {lookup && !lookup.entries.length && (
                            <p>未找到适用依据。可以更换关键词或补充原件，不会自动放行。</p>
                          )}
                          {lookup?.entries.map((entry) => (
                            <div key={entry.libraryId + ':' + entry.id} className={styles.row}>
                              <strong>{entry.title}</strong>
                              <p>{entry.text.slice(0, 180)}</p>
                              <button
                                onClick={() =>
                                  setDialog({
                                    type: 'rule',
                                    part,
                                    kind,
                                    entry,
                                    related: lookup.entries,
                                    lookup: 'query' in lookup ? lookup.query : part.name,
                                  })
                                }
                              >
                                对照原文并登记
                              </button>
                            </div>
                          ))}
                        </details>
                        {session.rules
                          .filter((r) => r.partId === part.id && r.cardKind === kind)
                          .map((r) => (
                            <p key={[r.libraryId, r.entryId, r.ruleKey, r.role].join(':')}>
                              {r.ruleKey} · {r.documentId} / {r.version} / {r.location}{' '}
                              <button
                                onClick={() => commit({ ...session, rules: session.rules.filter((old) => old !== r) })}
                              >
                                撤销此引用
                              </button>
                            </p>
                          ))}
                      </article>
                    )
                  })}
                </div>
              </section>
            )}
          </fieldset>
        )}
      </aside>
      {settingsOpen && (
        <dialog
          ref={settingsDialog}
          className={`${styles.dialog} ${styles.settingsDialog}`}
          aria-labelledby="industrial-model-title"
          onCancel={() => setSettingsOpen(false)}
        >
          <header className={styles.sectionHead}>
            <div>
              <span className={styles.kicker}>工控工作台 / AI 设置</span>
              <h2 id="industrial-model-title">知识库检索模型</h2>
            </div>
            <button type="button" aria-label="关闭模型配置" onClick={() => setSettingsOpen(false)}>
              关闭
            </button>
          </header>
          <ConnectionSettings />
        </dialog>
      )}
      {dialog?.type === 'hold' && (
        <HoldDialog
          hold={dialog}
          onClose={() => setDialog(undefined)}
          onInspect={() => {
            const target = document.getElementById('industrial-card-' + dialog.part.id + '-' + dialog.kind)
            setDialog(undefined)
            target?.scrollIntoView?.({ block: 'center' })
            target?.focus()
          }}
        />
      )}
      {dialog?.type === 'fact' && (
        <FactDialog
          part={dialog.part}
          kind={dialog.kind}
          fields={dialog.fields}
          onClose={() => setDialog(undefined)}
          onSave={(values) => {
            try {
              const s = current.current
              let flow = s.flow!
              for (const v of values) flow = setPartFact(flow, dialog.part.id, v.field, v.value, v.source)
              commit({ ...s, flow })
              setDialog(undefined)
              void resumePart(dialog.part.id)
            } catch (e) {
              setDialog(undefined)
              setMessage(errorText(e))
            }
          }}
        />
      )}
      {dialog?.type === 'rod' && session.flow && (
        <RodEvidenceDialog
          part={dialog.part}
          flow={session.flow}
          search={searchLibraryEntries}
          onClose={() => setDialog(undefined)}
          onSave={(snap, edits, originals) => {
            const s = current.current
            let flow = s.flow
            if (!flow || snap.binding !== rodBinding(flow, dialog.part)) {
              setDialog(undefined)
              setMessage('会话、图纸或挂载库已变化，请重新核对。')
              return
            }
            const error = validateRodEdits(snap, originals, edits)
            if (error) {
              setMessage(error)
              return
            }
            for (const [field, edit] of Object.entries(edits))
              flow = setPartFact(flow, dialog.part.id, field, edit.value, edit.source)
            const notes = Object.fromEntries(
              Object.entries(edits)
                .filter(([, e]) => e.decision.trim())
                .map(([k, e]) => [k, e.decision.trim()]),
            )
            flow = {
              ...flow,
              rodReviews: {
                ...flow.rodReviews,
                [dialog.part.id]: {
                  binding: snap.binding,
                  signature: snap.signature,
                  originals,
                  notes,
                  evidence: snap.hits,
                },
              },
            }
            commit({ ...s, flow })
            setDialog(undefined)
            void resumePart(dialog.part.id)
          }}
        />
      )}
      {dialog?.type === 'rule' && (
        <RuleReview
          {...dialog}
          revision={session.flow?.facts[dialog.part.id]?.drawingRevision?.value || dialog.part.drawingRevision}
          onClose={() => setDialog(undefined)}
          onSave={(rule) => {
            const s = current.current
            commit({
              ...s,
              rules: [
                ...s.rules.filter(
                  (r) =>
                    !(
                      r.partId === dialog.part.id &&
                      r.cardKind === rule.cardKind &&
                      r.entryId === rule.entryId &&
                      r.libraryId === rule.libraryId &&
                      r.ruleKey === rule.ruleKey &&
                      r.role === rule.role
                    ),
                ),
                { ...rule, partId: dialog.part.id, reviewRevision: newId() },
              ],
            })
            setDialog(undefined)
            void resumePart(dialog.part.id)
          }}
        />
      )}
      <div data-industrial-sheets className={styles.printView}>
        {printed.map((r) => (
          <CardSheet key={r.id} record={r} />
        ))}
      </div>
    </div>
  )
}
