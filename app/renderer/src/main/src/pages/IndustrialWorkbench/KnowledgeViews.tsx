import { useEffect, useState } from 'react'
import { inspectLibrary } from './engineAdapter'
import styles from './IndustrialWorkbench.module.scss'
import KnowledgeGraph from './KnowledgeGraph'
import LibraryTrial from './LibraryTrial'

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e))
const tabs = { knowledge: '知识条目', entities: '实体', vectors: '向量摘要' } as const
type Tab = keyof typeof tabs
type Result = {
  rows: {
    id: string
    title: string
    text: string
    type?: string
    page?: number
    details?: { label: string; value: string }[]
  }[]
  page: number
  total: number
  pageSize?: number
}
export function KnowledgeBrowser({
  libraries,
  browseId: id,
  choose,
}: {
  libraries: { id: string; name: string }[]
  browseId: string
  choose: (id: string) => void
}) {
  const [graphSelection, setGraphSelection] = useState<{ library: string; ids: string[] }>({ library: '', ids: [] })
  const [tab, chooseTab] = useState<Tab>('knowledge')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const [page, setPage] = useState(1)
  const [seq, setSeq] = useState(0)
  const [reply, setReply] = useState<{ key: string; result?: Result; error?: string }>()
  const selected = libraries.some((l) => l.id === id) ? id : libraries[0]?.id || ''
  const key = JSON.stringify([selected, tab, page, filter, seq])
  useEffect(() => {
    let live = true
    if (!selected) return
    void Promise.resolve()
      .then(() => inspectLibrary(selected, tab, page, filter))
      .then((result) => {
        if (live) setReply({ key, result })
      })
      .catch((e) => {
        if (live) setReply({ key, error: reason(e) })
      })
    return () => {
      live = false
    }
  }, [selected, tab, page, filter, key])
  const result = reply?.key === key ? reply.result : undefined
  const error = reply?.key === key ? reply.error : undefined
  return (
    <section className={styles.panel}>
      <div className={styles.sectionHead}>
        <div>
          <span className={styles.kicker}>资料目录</span>
          <h2>知识库浏览</h2>
        </div>
        <select
          aria-label="浏览知识库"
          style={{ width: 'auto' }}
          value={selected}
          onChange={(e) => {
            choose(e.target.value)
            setPage(1)
          }}
        >
          <option value="" disabled>
            选择知识库
          </option>
          {libraries.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </div>
      <p>浏览不会改变本批使用的库；条目、实体和向量摘要分别按所选库查询。</p>
      {selected && <LibraryTrial key={selected} libraryId={selected} />}
      <div className={styles.actions}>
        {(Object.keys(tabs) as Tab[]).map((t) => (
          <button
            aria-pressed={tab === t}
            type="button"
            key={t}
            onClick={() => {
              chooseTab(t)
              setPage(1)
              setFilter('')
              setQuery('')
            }}
          >
            {tabs[t]}
          </button>
        ))}
      </div>
      <form
        className={styles.actions}
        onSubmit={(e) => {
          e.preventDefault()
          setFilter(query.trim())
          setPage(1)
          setSeq((s) => s + 1)
        }}
      >
        <input
          aria-label="知识浏览关键词"
          placeholder="按关键词筛选"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button>查询</button>
      </form>
      {!selected ? (
        <p>目录为空，请先导入知识资料。</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : !result ? (
        <p>正在读取所选库…</p>
      ) : (
        <>
          <p>
            {tabs[tab]} · 共 {result.total} 项 · 第 {result.page} 页
          </p>
          <div className={styles.resultScroll}>
            <table className={styles.resultTable} aria-label={tabs[tab] + '结果'}>
              <thead>
                <tr>
                  {tab === 'entities' && <th>选取</th>}
                  <th>名称</th>
                  <th>类型</th>
                  <th>内容摘要</th>
                  <th>详情</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row, i) => (
                  <tr key={row.id + ':' + i}>
                    {tab === 'entities' && (
                      <td>
                        <input
                          type="checkbox"
                          aria-label={'在图谱选取 ' + row.title}
                          checked={graphSelection.library === selected && graphSelection.ids.includes(row.id)}
                          disabled={
                            graphSelection.library === selected &&
                            graphSelection.ids.length >= 3 &&
                            !graphSelection.ids.includes(row.id)
                          }
                          onChange={() =>
                            setGraphSelection((s) => {
                              const ids = s.library === selected ? s.ids : []
                              return {
                                library: selected,
                                ids: ids.includes(row.id)
                                  ? ids.filter((x) => x !== row.id)
                                  : [...ids, row.id].slice(0, 3),
                              }
                            })
                          }
                        />
                      </td>
                    )}
                    <td>{row.title || row.id}</td>
                    <td>{row.type || tabs[tab]}</td>
                    <td>
                      {(row.text || '无摘要').slice(0, 90)}
                      {row.text?.length > 90 ? '…' : ''}
                    </td>
                    <td>
                      <details>
                        <summary>详情</summary>
                        <small>
                          标识 {row.id}
                          {row.page ? ' · 第 ' + row.page + ' 页' : ''}
                        </small>
                        <p style={{ whiteSpace: 'pre-wrap' }}>{row.text || '没有可显示的正文。'}</p>
                        {row.details?.map((d, i) => (
                          <p key={i}>
                            {d.label}：{d.value}
                          </p>
                        ))}
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {tab === 'entities' && (
            <KnowledgeGraph
              libraryId={selected}
              selectedIds={graphSelection.library === selected ? graphSelection.ids : []}
            />
          )}
          {!result.rows.length && <p>本次查询未返回数据。</p>}
          <div className={styles.actions}>
            <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              上一页
            </button>
            <button
              disabled={!result.rows.length || page * (result.pageSize || 20) >= result.total}
              onClick={() => setPage((p) => p + 1)}
            >
              下一页
            </button>
          </div>
        </>
      )}
    </section>
  )
}

export { ConnectionSettings } from './ConnectionSettings'
