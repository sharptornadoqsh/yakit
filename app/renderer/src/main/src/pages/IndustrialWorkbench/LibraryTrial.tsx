import { useRef, useState } from 'react'
import { askKnowledge } from './engineAdapter'
import styles from './IndustrialWorkbench.module.scss'

export default function LibraryTrial({ libraryId }: { libraryId: string }) {
  const [question, setQuestion] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<Awaited<ReturnType<typeof askKnowledge>>>()
  const sequence = useRef(0)
  async function search() {
    if (busy || !question.trim()) return
    const id = ++sequence.current
    setBusy(true)
    setError('')
    setResult(undefined)
    try {
      const reply = await askKnowledge([libraryId], question.trim(), false)
      if (id !== sequence.current) return
      if (reply.sources.some((item) => item.libraryId !== libraryId)) throw new Error('返回的条目不属于当前知识库。')
      setResult(reply)
    } catch (e) {
      if (id === sequence.current) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (id === sequence.current) setBusy(false)
    }
  }
  const method = result?.retrieval?.find((item) => item.libraryId === libraryId)?.method
  return (
    <details className={styles.row}>
      <summary>试查知识库</summary>
      <p>只检索当前浏览的库，不调用聊天模型，也不写入对话。绑定本机向量索引的库会将查询文本发给其嵌入服务。</p>
      <form
        className={styles.actions}
        onSubmit={(e) => {
          e.preventDefault()
          void search()
        }}
      >
        <label>
          试查问题
          <input
            maxLength={512}
            value={question}
            onChange={(e) => {
              sequence.current++
              setQuestion(e.target.value)
              setBusy(false)
              setResult(undefined)
              setError('')
            }}
          />
        </label>
        <button disabled={busy || !question.trim()}>检索当前库</button>
      </form>
      {busy && <p role="status">正在检索当前库…</p>}
      {error && <p role="alert">检索失败：{error}</p>}
      {result && (
        <>
          <p role="status">
            本次方式：{method === 'semantic' ? '向量语义检索' : method === 'keyword' ? '关键词检索' : '服务未报告'} ·{' '}
            {result.sources.length ? '返回 ' + result.sources.length + ' 条原文' : '未命中原文'}
          </p>
          {result.sources.map((item) => (
            <article key={item.id} className={styles.citation}>
              <strong>{item.title}</strong> <small>{item.page ? '第 ' + item.page + ' 页' : '未记录页码'}</small>
              <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.text}</p>
            </article>
          ))}
        </>
      )}
    </details>
  )
}
