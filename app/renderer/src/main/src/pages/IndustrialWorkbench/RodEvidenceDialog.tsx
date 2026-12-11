import { useEffect, useRef, useState } from 'react'
import type { CardWorkflow, PartFact, PartSpec } from './cardWorkflow'
import {
  collectRodEvidence,
  criticalRodFields,
  differentValues,
  isValueHit,
  prepareRodFields,
  rodFields,
  rodHitSource,
  validateRodEdits,
  type RodEdit,
  type RodSearch,
  type RodSnapshot,
} from './rodEvidence'
import styles from './IndustrialWorkbench.module.scss'

export default function RodEvidenceDialog({
  part,
  flow,
  search,
  onClose,
  onSave,
}: {
  part: PartSpec
  flow: CardWorkflow
  search: RodSearch
  onClose(): void
  onSave(snap: RodSnapshot, edits: Record<string, RodEdit>, originals: Record<string, PartFact>): void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [snap, setSnap] = useState<RodSnapshot>()
  const [edits, setEdits] = useState<Record<string, RodEdit>>({})
  const [originals, setOriginals] = useState<Record<string, PartFact>>({})
  const [error, setError] = useState('')
  const [checked, setChecked] = useState(false)
  useEffect(() => {
    let live = true
    const node = ref.current
    node?.showModal()
    void collectRodEvidence(part, flow, search)
      .then((result) => {
        if (!live) return
        const seeded = prepareRodFields(part, flow, result)
        setEdits(seeded.edits)
        setOriginals(seeded.originals)
        setSnap(result)
      })
      .catch((e) => {
        if (live) setError('挂载库未完成核对：' + String(e))
      })
    return () => {
      live = false
      node?.close()
    }
  }, [part, flow, search])
  const amendDrawing = (field: string, patch: Partial<PartFact>) => {
    setChecked(false)
    setOriginals((prev) => ({ ...prev, [field]: { ...(prev[field] || { value: '', source: '' }), ...patch } }))
  }
  const edit = (field: string, changes: Partial<RodEdit>) => {
    setChecked(false)
    setEdits((prev) => ({ ...prev, [field]: { ...prev[field], ...changes } }))
  }
  return (
    <dialog ref={ref} className={styles.dialog} onCancel={onClose} aria-labelledby="rod-dialog-title">
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!snap || !checked) return
          const issue = validateRodEdits(snap, originals, edits)
          if (issue) setError(issue)
          else onSave(snap, edits, originals)
        }}
      >
        <h2 id="rod-dialog-title">本件图纸与挂载知识库核对</h2>
        <p>
          {part.drawingNumber} · {part.name} · {part.source}
        </p>
        {part.drawingNotes && (
          <details open>
            <summary>本页图面文字候选（请与原图核对）</summary>
            <pre style={{ whiteSpace: 'pre-wrap' }}>{part.drawingNotes}</pre>
          </details>
        )}
        <p>本件同版的明确取值可预填。通用工艺条文只作规则，按本件条件取用；工时材质匹配不等于代料。</p>
        {!snap && !error && <p>正在查当前对话挂载的库……</p>}
        {snap &&
          rodFields.map((field) => {
            const hits = snap.hits.filter(
              (h) => h.field === field && (h.scope !== 'conditional' || isValueHit(h, edits['材料牌号']?.value || '')),
            )
            const drawing = originals[field]
            const e = edits[field]
            const conflict = differentValues([
              drawing?.value === '图纸未注' ? '' : drawing?.value || '',
              ...hits.map((h) => h.value),
              e.value,
            ])
            return (
              <fieldset className={styles.fieldPair} key={field}>
                <legend>
                  {field}
                  {conflict && ' · 取值冲突'}
                </legend>
                {criticalRodFields.includes(field) && (
                  <>
                    <label>
                      图纸原标（未注可写“图纸未注”）
                      <input
                        required
                        value={drawing?.value || ''}
                        onChange={(v) => amendDrawing(field, { value: v.target.value })}
                      />
                    </label>
                    <label>
                      图纸页码及区域
                      <input
                        required
                        value={drawing?.source || ''}
                        onChange={(v) => amendDrawing(field, { source: v.target.value })}
                      />
                    </label>
                    {drawing?.value && drawing.value !== '图纸未注' && drawing.source && (
                      <button
                        type="button"
                        onClick={() => edit(field, { value: drawing.value, source: drawing.source })}
                      >
                        采用图纸原标
                      </button>
                    )}
                  </>
                )}
                {drawing && !criticalRodFields.includes(field) && (
                  <p>
                    图纸或原核对记录：{drawing.value} · {drawing.source}
                  </p>
                )}
                {hits.length > 0 && (
                  <details open={conflict}>
                    <summary>挂载库原文（{hits.length}）</summary>
                    {hits.map((h) => (
                      <p key={JSON.stringify(h)}>
                        {h.scope === 'part'
                          ? '本件同版'
                          : h.scope === 'conditional'
                            ? '按当前材质匹配：' + h.value
                            : '规则参考'}{' '}
                        · {rodHitSource(h)}
                        {h.scope !== 'rule' && (
                          <button
                            type="button"
                            onClick={() => edit(field, { value: h.value, source: '库候选：' + rodHitSource(h) })}
                          >
                            采用此候选
                          </button>
                        )}
                        {h.scope === 'rule' && (
                          <button type="button" onClick={() => edit(field, { source: rodHitSource(h) })}>
                            引用此规则并核对适用条件
                          </button>
                        )}
                      </p>
                    ))}
                  </details>
                )}
                {!hits.length && <small>本批挂载库没有可定位的该字段原文。</small>}
                <label>
                  核定值
                  <input required value={e.value} onChange={(v) => edit(field, { value: v.target.value })} />
                </label>
                <label>
                  原文位置或计算依据
                  <input required value={e.source} onChange={(v) => edit(field, { source: v.target.value })} />
                </label>
                {conflict && (
                  <label>
                    本件差异裁决依据
                    <input
                      required
                      value={e.decision}
                      placeholder="有效图纸条款，或本单变更记录号及条款"
                      onChange={(v) => edit(field, { decision: v.target.value })}
                    />
                  </label>
                )}
              </fieldset>
            )
          })}
        {snap && (
          <label>
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            已逐项对照本件图纸、有效规则、版次及差异裁决依据
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <footer className={styles.actions}>
          <button type="button" onClick={onClose}>
            稍后核对
          </button>
          <button disabled={!snap || !checked}>保存本件核对</button>
        </footer>
      </form>
    </dialog>
  )
}
