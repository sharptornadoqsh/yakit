import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { CardKind, PartSpec } from './cardWorkflow'
import styles from './IndustrialWorkbench.module.scss'

export const cardLabel: Record<CardKind, string> = { machining: '机加工卡', assembly: '装配卡' }

interface Props {
  part: PartSpec
  kind: CardKind
  fields: string[]
  onSave: (values: { field: string; value: string; source: string }[]) => void
  onClose: () => void
}

export default function FactDialog({ part, kind, fields, onSave, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [sources, setSources] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const updates = fields
      .filter((key) => values[key]?.trim() || sources[key]?.trim())
      .map((field) => ({
        field,
        value: values[field]?.trim() || '',
        source: sources[field]?.trim() || '',
      }))
    if (!updates.length || updates.some((it) => !it.value || !it.source)) {
      setError('每个补录项请同时填写数值或文字，以及可复查的出处。')
      return
    }
    onSave(updates)
  }
  return (
    <dialog ref={dialog} className={styles.dialog} onCancel={onClose} aria-labelledby="industrial-fact-title">
      <form onSubmit={submit}>
        <small>单件待确认</small>
        <h2 id="industrial-fact-title">
          {part.name} · {cardLabel[kind]}
        </h2>
        <p>
          {part.drawingNumber || '未标图号'} · {part.source || '未标识图位置'}
        </p>
        <p>只补录能从原件或复核记录确认的事实。未填的项目继续保留，其他件不受影响。</p>
        {fields.map((field) => (
          <fieldset key={field} className={styles.fieldPair}>
            <legend>{field === 'drawingRevision' ? '图纸修订' : field}</legend>
            <label>
              确认值
              <input value={values[field] ?? ''} onChange={(e) => setValues({ ...values, [field]: e.target.value })} />
            </label>
            <label>
              出处
              <input
                placeholder="文件、页码、区域或复核记录"
                value={sources[field] ?? ''}
                onChange={(e) => setSources({ ...sources, [field]: e.target.value })}
              />
            </label>
          </fieldset>
        ))}
        {error && <p role="alert">{error}</p>}
        <footer className={styles.actions}>
          <button type="button" onClick={onClose}>
            稍后处理
          </button>
          <button className={styles.primary}>保存并复核本件</button>
        </footer>
      </form>
    </dialog>
  )
}
