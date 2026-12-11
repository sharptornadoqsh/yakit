import { useEffect, useRef, useState } from 'react'
import type { CardKind, PartSpec } from './cardWorkflow'
import { reviewError, type ReviewedRule, type SourceEntry, type Requirement } from './cardRecords'
import { cardLabel } from './FactDialog'
import styles from './IndustrialWorkbench.module.scss'
import { isRod } from './rodEvidence'
import type { RodOperation } from './rodOperation'
import { readVector } from './rodSketch'

export default function RuleReview(props: {
  entry: SourceEntry
  related: SourceEntry[]
  lookup: string
  part: PartSpec
  revision: string
  kind: CardKind
  onClose: () => void
  onSave: (rule: ReviewedRule) => void
}) {
  const { entry, part, revision, kind } = props
  const rod = isRod(part.name, kind)
  const dialog = useRef<HTMLDialogElement>(null)
  const [rule, setRule] = useState<ReviewedRule>({
    libraryId: entry.libraryId,
    entryId: entry.id,
    partName: part.name,
    drawingNumber: part.drawingNumber,
    drawingRevision: revision || undefined,
    cardKind: kind,
    role: 'process',
    enabled: false,
    ruleKey: '',
    documentId: '',
    location: entry.page ? '第 ' + entry.page + ' 页' : '',
    version: '',
    quote: '',
  })
  const [error, setError] = useState('')
  const [imagePending, setImagePending] = useState(false)
  const update = (value: Partial<ReviewedRule>) => setRule((prev) => ({ ...prev, ...value }))
  const op = (key: keyof RodOperation, label: string, required = false) => (
    <label key={key}>
      {label}
      <input
        required={required}
        value={rule.operation?.[key] || ''}
        onChange={(e) => update({ operation: { name: '', ...rule.operation, [key]: e.target.value } })}
      />
    </label>
  )
  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])
  const labels = {
    documentId: '原文档名称或标识',
    version: '文档版次或内容摘要',
    location: '页 / 章节 / 条款',
    ruleKey: '工序号或格式规则编号',
  }
  return (
    <dialog ref={dialog} className={styles.dialog} onCancel={props.onClose} aria-labelledby="industrial-rule-title">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const issue = reviewError(rule, entry, props.related)
          if (issue) setError(issue)
          else {
            const ids = new Set([entry.id, rule.time?.reference?.entryId, rule.sketch?.reference?.entryId])
            const sources = [
              entry,
              ...props.related.filter((it) => it.libraryId === entry.libraryId && it.id !== entry.id && ids.has(it.id)),
            ]
            props.onSave({ ...rule, lookup: props.lookup, sources })
          }
        }}
      >
        <small>知识库依据复核</small>
        <h2 id="industrial-rule-title">
          {part.name} · {cardLabel[kind]}
        </h2>
        <p>检索命中并不等于规则适用。对照原件确认版次和范围，逐项引用实际要求。</p>
        <details open className={styles.row}>
          <summary>
            {entry.title || '知识条目'} · {entry.id}
          </summary>
          <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 180, overflow: 'auto' }}>{entry.text}</pre>
        </details>
        <label>
          用途
          <select value={rule.role} onChange={(e) => update({ role: e.target.value as ReviewedRule['role'] })}>
            <option value="process">本件工序要求</option>
            <option value="format">制卡格式依据</option>
          </select>
        </label>
        <div className={styles.grid}>
          {(Object.keys(labels) as (keyof typeof labels)[]).map((key) => (
            <label key={key}>
              {labels[key]}
              <input required value={rule[key]} onChange={(e) => update({ [key]: e.target.value })} />
            </label>
          ))}
        </div>
        <label>
          {rule.role === 'process' ? '工序内容原文（按工序序号登记）' : '格式要求原文'}
          <textarea required rows={3} value={rule.quote} onChange={(e) => update({ quote: e.target.value })} />
        </label>
        {rule.role === 'process' && rod && (
          <fieldset className={styles.grid}>
            <legend>本件工序栏目（从本序依据取用）</legend>
            {op('name', '工序名称', true)}
            {op('equipment', '设备')}
            {op('tool', '工具名称')}
            {op('spec', '工具规格')}
            {op('fixture', '工装／吊具')}
          </fieldset>
        )}
        {rule.role === 'process' &&
          (['time', 'sketch'] as const).map((key) => {
            const value = rule[key]
            const label = key === 'time' ? '工时' : '工序图'
            const alternatives = props.related.filter(
              (other) => other.libraryId === entry.libraryId && other.id !== entry.id,
            )
            const ref = value?.reference
            const extraEntry = alternatives.find((other) => other.id === ref?.entryId)
            const change = (patch: Partial<Requirement>) => update({ [key]: { ...value, ...patch } })
            return (
              <fieldset className={styles.fieldPair} key={key}>
                <legend>{label}</legend>
                <label>
                  适用性
                  <select
                    required
                    value={value?.mode || ''}
                    onChange={(e) => change({ mode: e.target.value as Requirement['mode'] })}
                  >
                    <option value="">选择已核对的结论</option>
                    <option value="required">本工序要求提供</option>
                    <option value="not_applicable">有依据表明不适用</option>
                  </select>
                </label>
                {!!alternatives.length && (
                  <label>
                    依据条目
                    <select
                      value={ref?.entryId || ''}
                      onChange={(e) => {
                        const item = alternatives.find((other) => other.id === e.target.value)
                        change({
                          excerpt: '',
                          reference: item
                            ? {
                                entryId: item.id,
                                documentId: '',
                                version: '',
                                location: item.page ? '第 ' + item.page + ' 页' : '',
                              }
                            : undefined,
                        })
                      }}
                    >
                      <option value="">使用当前工序条目</option>
                      {alternatives.map((other) => (
                        <option value={other.id} key={other.id}>
                          {other.title} · {other.id}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {ref && extraEntry && (
                  <>
                    <pre style={{ whiteSpace: 'pre-wrap', maxHeight: 120, overflow: 'auto' }}>{extraEntry.text}</pre>
                    {(['documentId', 'version', 'location'] as const).map((field) => (
                      <label key={field}>
                        {labels[field]}
                        <input
                          required
                          value={ref[field]}
                          onChange={(e) => change({ reference: { ...ref, [field]: e.target.value } })}
                        />
                      </label>
                    ))}
                  </>
                )}
                <label>
                  {value?.mode === 'not_applicable'
                    ? '不适用依据原文'
                    : key === 'time'
                      ? '适用于本件的核定工时原文（含单位）'
                      : '图样要求或图号原文'}
                  <textarea
                    required
                    value={value?.excerpt || ''}
                    onChange={(e) => change({ excerpt: e.target.value })}
                  />
                </label>
                {key === 'time' && value?.mode === 'required' && rod && (
                  <div className={styles.grid}>
                    {op('machine', '机器工时（含单位）')}
                    {op('labor', '人工工时（含单位）')}
                    {op('outside', '外协原值（工程量保留单位）')}
                  </div>
                )}
                {key === 'time' && value?.mode === 'required' && !rod && (
                  <label>
                    原文中的核定工时（数值及单位）
                    <input
                      required
                      value={value.value || ''}
                      onChange={(e) => change({ value: e.target.value })}
                      placeholder="例如：原文写明的 8 分钟"
                    />
                  </label>
                )}
                {key === 'sketch' &&
                  value?.mode === 'required' &&
                  rod &&
                  op('drawingCheck', '本件本序的模板、原生图元及标注核对记录', true)}
                {key === 'sketch' && value?.mode === 'required' && (
                  <label>
                    已核对的实际图样
                    <input
                      required
                      type="file"
                      accept={rod ? '.svg,image/svg+xml' : 'image/png,image/jpeg'}
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        update({ image: undefined, imageName: undefined })
                        if (!file) return
                        const reader = new FileReader()
                        setImagePending(true)
                        reader.onload = async () => {
                          try {
                            const img = new Image()
                            const raw = String(reader.result)
                            const image = rod ? 'data:image/svg+xml;base64,' + raw.slice(raw.indexOf(',') + 1) : raw
                            if (rod) readVector(image)
                            img.src = image
                            await img.decode()
                            update({ image: img.src, imageName: file.name })
                          } catch (e) {
                            setError(e instanceof Error ? e.message : '图样不是可读取的图像，请重新选择。')
                          } finally {
                            setImagePending(false)
                          }
                        }
                        reader.onerror = () => {
                          setError('未能读取图样，请重新选择。')
                          setImagePending(false)
                        }
                        reader.readAsDataURL(file)
                      }}
                    />
                  </label>
                )}
              </fieldset>
            )
          })}
        <div className={styles.chips}>
          <label>
            <input
              type="checkbox"
              required
              checked={rule.enabled}
              onChange={(e) => update({ enabled: e.target.checked })}
            />
            已对照原件，确认当前有效且适用于本件及卡型
          </label>
        </div>
        {error && <p role="alert">{error}</p>}
        <footer className={styles.actions}>
          <button type="button" onClick={props.onClose}>
            取消
          </button>
          <button disabled={imagePending} className={styles.primary}>
            引用到本件
          </button>
        </footer>
      </form>
    </dialog>
  )
}
