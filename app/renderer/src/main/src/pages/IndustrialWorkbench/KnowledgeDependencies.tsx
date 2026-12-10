import { useRef, useState } from 'react'
import { listKnowledgeDependencies, installKnowledgeDependency, startLocalEmbedding } from './engineAdapter'

type Item = Awaited<ReturnType<typeof listKnowledgeDependencies>>[number]
type LocalResult = Awaited<ReturnType<typeof startLocalEmbedding>>
const groupLabel = { embedding: '本机嵌入', document: '文档处理', media: '音视频处理' }
const statusLabel = { ready: '已就绪', missing: '未就绪', unsupported: '当前引擎或平台不支持', unknown: '尚未核清状态' }
const errorText = (e: unknown) => (e instanceof Error ? e.message : '操作失败，请重新检查状态。')

export default function KnowledgeDependencies() {
  const [items, setItems] = useState<Item[]>([])
  const [busy, setBusy] = useState(''),
    [status, setStatus] = useState('')
  const [pending, setPending] = useState<{ action: 'install' | 'start'; name: string } | null>(null)
  const [result, setResult] = useState<LocalResult | null>(null)
  const lock = useRef(false),
    checked = useRef(false)
  async function work(label: string, fn: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(label)
    setStatus('')
    try {
      await fn()
    } catch (e) {
      setStatus(errorText(e))
    } finally {
      lock.current = false
      setBusy('')
    }
  }
  const refresh = () =>
    work('正在向本机引擎核对依赖…', async () => {
      const rows = await listKnowledgeDependencies()
      setItems(rows)
      checked.current = true
      setStatus('已刷新。组件就绪只代表本机文件可用，不代表模型已运行。')
    })
  async function confirm() {
    if (!pending) return
    const task = pending
    setPending(null)
    if (task.action === 'install')
      await work('引擎正在下载并验证所选组件…', async () => {
        const item = await installKnowledgeDependency(task.name)
        setItems((old) => old.map((v) => (v.name === item.name ? item : v)))
        setStatus(item.ready ? item.label + '：已由引擎重新核对为就绪。' : '安装已返回，但尚未核验为就绪。')
      })
    else
      await work('正在验证本机嵌入端点，必要时启动已安装的模型…', async () => {
        setResult(null)
        const next = await startLocalEmbedding()
        setResult(next)
        setStatus(next.notice)
      })
  }
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open && !checked.current && !lock.current) void refresh()
      }}
    >
      <summary>知识库依赖与本机模型</summary>
      <p>
        使用内网嵌入服务时，只需配置并测试内网端点，不必安装本机
        Qwen3。处理图纸、图片或文字也不需要音视频组件。按实际用途选择，工作台不会自动安装。
      </p>
      <button type="button" disabled={!!busy} onClick={() => void refresh()}>
        刷新依赖状态
      </button>
      {(['embedding', 'document', 'media'] as const).map((group) => {
        const rows = items.filter((v) => v.group === group)
        return !rows.length ? null : (
          <section key={group}>
            <h4>{groupLabel[group]}</h4>
            <ul>
              {rows.map((row) => (
                <li key={row.name}>
                  <b>{row.label}</b> <small>{row.name}</small> · {statusLabel[row.status]}
                  {row.status === 'missing' && row.supported && (
                    <button
                      type="button"
                      disabled={!!busy}
                      onClick={() => setPending({ action: 'install', name: row.name })}
                    >
                      安装 {row.label}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )
      })}
      <button type="button" disabled={!!busy} onClick={() => setPending({ action: 'start', name: '' })}>
        验证或启动本机 Qwen3
      </button>
      {pending && (
        <div role="group" aria-label="确认依赖操作">
          {pending.action === 'install' ? (
            <p>
              仅为本机引擎安装 <b>{pending.name}</b>
              。这会从引擎配置的官方来源下载文件、占用磁盘；离线机器请先预置组件。不会强制重装。
            </p>
          ) : (
            <p>
              将以非业务短句验证本机
              127.0.0.1:11435；若端口空闲且组件已就绪，才请求官方引擎启动本机模型。不会自动下载、覆盖端口或更改当前嵌入配置。
            </p>
          )}
          <button type="button" disabled={!!busy} onClick={() => void confirm()}>
            {pending.action === 'install' ? '确认下载并安装' : '确认验证或启动'}
          </button>
          <button type="button" disabled={!!busy} onClick={() => setPending(null)}>
            取消
          </button>
        </div>
      )}
      <p role="status">{busy || status}</p>
      {result?.ready && (
        <p>
          <b>真实向量响应</b> · 接口 <code>{result.baseUrl}</code> · 模型 <code>{result.model}</code> · 维度{' '}
          {result.dimension}。以上信息尚未写入当前嵌入设置。
        </p>
      )}
    </details>
  )
}
