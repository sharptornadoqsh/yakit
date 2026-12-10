import { useState } from 'react'
import { importLibraryPackage, exportLibraryPackage } from './engineAdapter'

interface Props {
  libraries: { id: string; name: string }[]
  onImported: () => Promise<void>
}

export default function KnowledgeTransfer({ libraries, onImported }: Props) {
  const [name, setName] = useState('')
  const [id, setId] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  async function transfer(direction: 'import' | 'export') {
    setBusy(true)
    setStatus('')
    try {
      if (direction === 'import') {
        const result = await importLibraryPackage(name.trim() || undefined)
        if (!result.canceled) await onImported()
        setStatus(result.canceled ? '已取消导入。' : `已导入知识库：${result.name}。请按本批需要选择。`)
      } else {
        const result = await exportLibraryPackage(id)
        setStatus(result.canceled ? '已取消导出。' : `已导出：${result.fileName}`)
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <details>
      <summary>迁移已有知识库（.rag）</summary>
      <p>导入已有 Memfit 知识库，或将单个库导出备份。导入不会自动改变本批引用范围。</p>
      <label>
        导入后的库名（可留空） <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <button type="button" disabled={busy} onClick={() => void transfer('import')}>
        选择知识库包
      </button>
      <label>
        要导出的库{' '}
        <select value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">请选择</option>
          {libraries.map((lib) => (
            <option key={lib.id} value={lib.id}>
              {lib.name}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        disabled={busy || !libraries.some((lib) => lib.id === id)}
        onClick={() => void transfer('export')}
      >
        导出知识库包
      </button>
      <p role="status">{busy ? '正在处理知识库包…' : status}</p>
    </details>
  )
}
