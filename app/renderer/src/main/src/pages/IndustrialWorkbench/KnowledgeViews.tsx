import { useEffect, useState } from 'react'
import {
  inspectLibrary,
  getEmbeddingSettings,
  setEmbeddingSettings,
  testEmbedding,
  getChatSettings,
  setChatSettings,
  testChat,
} from './engineAdapter'
import styles from './IndustrialWorkbench.module.scss'
import KnowledgeGraph from './KnowledgeGraph'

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

export function ConnectionSettings() {
  const [form, setForm] = useState({
    mode: 'unconfigured',
    baseUrl: '',
    model: '',
    dimension: '',
    revision: '',
    key: '',
  })
  const [hasKey, setHasKey] = useState(false)
  const [storedUrl, setStoredUrl] = useState('')
  const [removeKey, setRemoveKey] = useState(false)
  const [profile, setProfile] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [dirty, setDirty] = useState(false)
  useEffect(() => {
    let live = true
    void Promise.resolve()
      .then(getEmbeddingSettings)
      .then((s) => {
        if (!live) return
        setForm({
          mode: s.mode,
          baseUrl: s.baseUrl || '',
          model: s.model || '',
          dimension: s.dimension ? String(s.dimension) : '',
          revision: s.revision || '',
          key: '',
        })
        setStoredUrl(s.baseUrl || '')
        setHasKey(s.hasKey)
        setProfile(s.profileId)
        setLoaded(true)
      })
      .catch((e) => {
        if (live) setMessage('读取配置失败：' + reason(e))
      })
    return () => {
      live = false
    }
  }, [])
  const change = (field: keyof typeof form, value: string) => {
    setDirty(true)
    setForm((old) => ({ ...old, [field]: value }))
  }
  const save = async () => {
    if (form.mode !== 'engine' && form.mode !== 'custom') return
    setBusy(true)
    try {
      if (form.mode === 'custom' && hasKey && storedUrl !== form.baseUrl.trim() && !form.key && !removeKey)
        throw new Error('地址已更换。请重新输入此服务的凭据，或明确选择不使用凭据。')
      await setEmbeddingSettings({
        mode: form.mode,
        baseUrl: form.baseUrl.trim(),
        model: form.model.trim(),
        dimension: Number(form.dimension) || 0,
        revision: form.revision.trim(),
        ...(removeKey ? { apiKey: null } : form.key ? { apiKey: form.key } : {}),
      })
      const s = await getEmbeddingSettings()
      setStoredUrl(s.baseUrl || '')
      setHasKey(s.hasKey)
      setRemoveKey(false)
      setProfile(s.profileId)
      setDirty(false)
      setMessage('配置已保存；尚未测试连接。')
    } catch (e) {
      setMessage('保存失败：' + reason(e))
    } finally {
      setForm((old) => ({ ...old, key: '' }))
      setBusy(false)
    }
  }
  const test = async () => {
    setBusy(true)
    try {
      const r = await testEmbedding()
      setMessage('连接测试通过：' + r.model + '，返回 ' + r.dimension + ' 维向量。')
    } catch (e) {
      setMessage('连接测试失败：' + reason(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className={styles.panel}>
      <span className={styles.kicker}>配置</span>
      <h2>模型与连接</h2>
      <p>工艺问答与知识萃取使用不同服务。聊天模型由引擎配置；没有可用聊天模型时仍可查看所选库原文。</p>
      <fieldset disabled={busy || !loaded} className={styles.fieldPair}>
        <legend>萃取用向量服务</legend>
        <label>
          连接模式
          <select value={form.mode} onChange={(e) => change('mode', e.target.value)}>
            <option value="unconfigured" disabled>
              尚未配置
            </option>
            <option value="custom">指定服务地址</option>
            <option value="engine">使用引擎默认服务</option>
          </select>
        </label>
        {form.mode === 'custom' && (
          <>
            <label>
              服务地址
              <input type="url" value={form.baseUrl} onChange={(e) => change('baseUrl', e.target.value)} />
            </label>
            <label>
              模型名
              <input value={form.model} onChange={(e) => change('model', e.target.value)} />
            </label>
            <label>
              向量维度
              <input
                type="number"
                min={1}
                value={form.dimension}
                onChange={(e) => change('dimension', e.target.value)}
              />
            </label>
            <label>
              服务修订（选填）
              <input value={form.revision} onChange={(e) => change('revision', e.target.value)} />
            </label>
            <label>
              访问凭据（选填）
              <input
                type="password"
                autoComplete="off"
                placeholder={hasKey ? '已保存凭据；留空不改' : '仅需要认证时填写'}
                value={form.key}
                onChange={(e) => change('key', e.target.value)}
              />
            </label>
          </>
        )}
        {form.mode === 'engine' && <p>默认服务可能使用 AIBalance，请核对处理企业资料的许可和网络位置后再测试。</p>}
        {form.mode === 'custom' && (
          <label>
            <span>
              <input
                type="checkbox"
                checked={removeKey}
                onChange={(e) => {
                  setRemoveKey(e.target.checked)
                  setDirty(true)
                }}
              />{' '}
              移除已存凭据 / 新服务不使用凭据
            </span>
          </label>
        )}
        <div className={styles.actions}>
          <button disabled={busy || !dirty || form.mode === 'unconfigured'} onClick={save}>
            保存向量配置
          </button>
          <button disabled={busy || dirty || form.mode === 'unconfigured'} onClick={test}>
            用短文本测试已保存配置
          </button>
        </div>
      </fieldset>
      <small>{profile ? '当前配置标识：' + profile : ''}</small>
      {message && <p role="status">{message}</p>}
      <ChatSettings />
    </section>
  )
}

function ChatSettings() {
  const [fields, setFields] = useState({ baseUrl: '', model: '', key: '', source: 'none', hasKey: false, oldUrl: '' })
  const [remove, setRemove] = useState(false),
    [engine, setEngine] = useState(true),
    [notice, setNotice] = useState(''),
    [dirty, setDirty] = useState(false),
    [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    void Promise.resolve()
      .then(getChatSettings)
      .then((r) => {
        if (live) {
          setFields({
            baseUrl: r.baseUrl || '',
            model: r.model || '',
            key: '',
            source: r.source,
            hasKey: r.hasKey,
            oldUrl: r.baseUrl || '',
          })
          setEngine(r.source !== 'workbench')
        }
      })
      .catch(() => {
        if (live) setNotice('未能读取聊天模型配置。')
      })
    return () => {
      live = false
    }
  }, [])
  const edit = (key: 'baseUrl' | 'model' | 'key', value: string) => {
    setDirty(true)
    setFields((s) => ({ ...s, [key]: value }))
  }
  const save = async () => {
    setBusy(true)
    try {
      if (!engine && fields.hasKey && fields.oldUrl !== fields.baseUrl.trim() && !fields.key && !remove)
        throw new Error('更换聊天服务后须重新输入凭据，或明确选择不使用凭据。')
      await setChatSettings({
        baseUrl: fields.baseUrl.trim(),
        model: fields.model.trim(),
        useEngine: engine,
        ...(remove ? { apiKey: null } : fields.key ? { apiKey: fields.key } : {}),
      })
      const r = await getChatSettings()
      setFields({
        baseUrl: r.baseUrl || '',
        model: r.model || '',
        key: '',
        source: r.source,
        hasKey: r.hasKey,
        oldUrl: r.baseUrl || '',
      })
      setDirty(false)
      setRemove(false)
      setEngine(r.source !== 'workbench')
      setNotice('聊天配置已保存。')
    } catch (e) {
      setNotice(reason(e))
    } finally {
      setBusy(false)
      setFields((s) => ({ ...s, key: '' }))
    }
  }
  return (
    <details className={styles.row}>
      <summary>工控生成模型（可选）</summary>
      <p>
        工艺问答在明确勾选后才向生成模型发送所选库摘录；仅看原文不调用生成模型。另行启动语义萃取会向已配置的生成模型发送文件片段、向绑定的向量服务发送文本。向量测试成功不表示萃取完整。
      </p>
      <fieldset disabled={busy} className={styles.fieldPair}>
        <legend>聊天服务</legend>
        <label>
          使用方式
          <select
            value={engine ? 'engine' : 'custom'}
            onChange={(e) => {
              setEngine(e.target.value === 'engine')
              setDirty(true)
            }}
          >
            <option value="engine">优先使用引擎已有配置</option>
            <option value="custom">指定独立的内网兼容服务</option>
          </select>
        </label>
        {!engine && (
          <>
            <label>
              聊天服务地址
              <input type="url" value={fields.baseUrl} onChange={(e) => edit('baseUrl', e.target.value)} />
            </label>
            <label>
              生成模型名称
              <input value={fields.model} onChange={(e) => edit('model', e.target.value)} />
            </label>
            <label>
              聊天服务凭据
              <input
                type="password"
                autoComplete="off"
                value={fields.key}
                placeholder={fields.hasKey ? '同一地址可留空保留' : '可选，不复用向量服务凭据'}
                onChange={(e) => edit('key', e.target.value)}
              />
            </label>
            <label>
              <span>
                <input
                  type="checkbox"
                  checked={remove}
                  onChange={(e) => {
                    setRemove(e.target.checked)
                    setDirty(true)
                  }}
                />{' '}
                清除聊天凭据 / 不使用凭据
              </span>
            </label>
          </>
        )}
        <small>
          当前来源：
          {fields.source === 'workbench' ? '工控工作台' : fields.source === 'engine' ? '引擎已有配置' : '未配置'}
        </small>
        <div className={styles.actions}>
          <button disabled={!dirty} onClick={save}>
            保存聊天配置
          </button>
          <button
            disabled={dirty || fields.source === 'none'}
            onClick={async () => {
              setBusy(true)
              try {
                const r = await testChat()
                setNotice('聊天服务短文本测试通过：' + r.model)
              } catch (e) {
                setNotice(reason(e))
              } finally {
                setBusy(false)
              }
            }}
          >
            测试已保存聊天配置
          </button>
        </div>
      </fieldset>
      {notice && <p role="status">{notice}</p>}
    </details>
  )
}
