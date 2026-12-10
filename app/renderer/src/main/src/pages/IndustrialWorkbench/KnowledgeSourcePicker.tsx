import { useMemo, useRef, useState } from 'react'
import {
  matchKnowledgeFiles,
  parseKnowledgeIndex,
  verifyKnowledgeFiles,
  type KnowledgeSource,
} from './knowledgeSourceSelection'

type Selection = { files: File[]; sources: KnowledgeSource[] }

export default function KnowledgeSourceSelection({
  disabled = false,
  onConfirm,
  onInvalidate,
}: {
  disabled?: boolean
  onConfirm: (files: File[], sources: KnowledgeSource[]) => void
  onInvalidate?: () => void
}) {
  const [index, setIndex] = useState<KnowledgeSource[]>([])
  const [directory, setDirectory] = useState<File[] | null>(null)
  const [chosen, setChosen] = useState<number[]>([])
  const [verified, setVerified] = useState<Selection>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const generation = useRef(0)
  const dirInput = useRef<HTMLInputElement | null>(null)
  const rows = useMemo(() => matchKnowledgeFiles(index, directory ?? [], directory !== null), [index, directory])
  const eligible = rows.filter((row) => !row.reasons.length)
  const reset = () => {
    onInvalidate?.()
    generation.current++
    setChosen([])
    setVerified(undefined)
    setMessage('')
  }
  async function loadIndex(file: File) {
    reset()
    setIndex([])
    setDirectory(null)
    if (dirInput.current) dirInput.current.value = ''
    const turn = generation.current
    setBusy(true)
    try {
      if (!/\.csv$/i.test(file.name) || file.size > 4 * 1024 * 1024)
        throw new Error('请选择不超过 4 MiB 的 UTF-8 资料目录 CSV。')
      const data = await parseKnowledgeIndex(await file.text())
      if (turn === generation.current) {
        setIndex(data)
        setMessage(data.length ? '目录已读取。请选择包含“01_现用知识库”的资料包根目录。' : '目录没有数据行。')
      }
    } catch (e) {
      if (turn === generation.current) setMessage(String(e instanceof Error ? e.message : e))
    } finally {
      if (turn === generation.current) setBusy(false)
    }
  }
  async function checkFiles() {
    const turn = generation.current
    setBusy(true)
    setVerified(undefined)
    setMessage('正在本机逐一核对所选原件的摘要…')
    try {
      const result = await verifyKnowledgeFiles(chosen.map((i) => rows[i]))
      if (turn === generation.current) {
        setVerified(result)
        setMessage('所选原件的相对路径与 SHA-256 均已核对。请复核下方清单后确认。')
      }
    } catch (e) {
      if (turn === generation.current) setMessage(String(e instanceof Error ? e.message : e))
    } finally {
      if (turn === generation.current) setBusy(false)
    }
  }
  return (
    <details>
      <summary>目录筛选导入</summary>
      <p>按资料包目录选取候选原件；“启用”不等于工程批准。此处仅核对、选择文件，确认后仍需单独点击知识萃取。</p>
      <fieldset disabled={disabled || busy}>
        <legend>选择资料目录和原件位置</legend>
        <label>
          资料目录 CSV
          <input
            type="file"
            accept=".csv"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void loadIndex(file)
            }}
          />
        </label>
        <label>
          资料包根目录
          <input
            type="file"
            multiple
            ref={(el) => {
              dirInput.current = el
              el?.setAttribute('webkitdirectory', '')
            }}
            disabled={!index.length}
            onChange={(e) => {
              const files = Array.from(e.target.files || [])
              if (!files.length) return
              reset()
              setDirectory(files)
            }}
          />
        </label>
        {index.length > 0 && (
          <>
            <p>
              目录共 {index.length} 条；当前条件可选 {eligible.length} 条；已选 {chosen.length}{' '}
              条。仅对勾选文件读取内容、计算摘要。
            </p>
            <ul>
              {rows.map((row, i) => (
                <li key={i}>
                  <label>
                    <input
                      type="checkbox"
                      checked={chosen.includes(i)}
                      disabled={!row.file || !!row.reasons.length}
                      onChange={(e) => {
                        setVerified(undefined)
                        setMessage('')
                        onInvalidate?.()
                        setChosen(e.target.checked ? [...chosen, i] : chosen.filter((n) => n !== i))
                      }}
                    />
                    {row.source.filename}
                  </label>
                  <small>
                    {' '}
                    · {row.source.library} / {row.source.category} · {row.source.status} · 明确启用{' '}
                    {row.source.activeChunks}/{row.source.chunks} 个分块 · 工程批准：{row.source.approval}
                  </small>
                  <div>
                    {row.reasons.length
                      ? '排除：' + row.reasons.join('；')
                      : row.file
                        ? '候选，尚待人工选用'
                        : '等待定位原件'}
                    {row.notes.length > 0 && '；' + row.notes.join('；')}
                  </div>
                  <small>{row.source.relativePath}</small>
                </li>
              ))}
            </ul>
            <button type="button" disabled={!chosen.length} onClick={() => void checkFiles()}>
              核验所选原件
            </button>
          </>
        )}
        {verified && (
          <>
            <h4>待确认来源</h4>
            <ul>
              {verified.sources.map((s) => (
                <li key={s.relativePath}>
                  {s.relativePath} · 工程批准：{s.approval}
                  <br />
                  <small>SHA-256：{s.sha256}</small>
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => {
                onConfirm(verified.files, verified.sources)
                setVerified(undefined)
                setMessage('已选入建库清单，尚未上传或萃取。')
              }}
            >
              确认将这些资料选入建库清单
            </button>
          </>
        )}
      </fieldset>
      <p role="status">{message}</p>
    </details>
  )
}
