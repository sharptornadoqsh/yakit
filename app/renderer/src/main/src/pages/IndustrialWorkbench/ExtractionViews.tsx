import { useEffect, useRef, useState } from 'react'
import { listExtractionJobs, onExtractionJob, pauseExtractionJob, retryExtractionJob } from './engineAdapter'
import styles from './IndustrialWorkbench.module.scss'

import type { JobView } from './industrialServices'
const labels: Record<JobView['status'], string> = {
  queued: '已排队',
  running: '执行中',
  paused: '已暂停',
  interrupted: '上次运行中断',
  failed: '失败',
  needs_rebuild: '需新建任务',
  completed: '已完成',
  superseded: '已替代',
}
const stages: Record<JobView['stage'], string> = {
  queued: '已登记任务',
  preparing: '准备配置与知识库',
  checking_source: '核对源文件',
  extracting: '切片与知识萃取',
  verifying: '检查目标库回读',
  finalizing: '提交已验证知识库',
  finished: '已结束',
}
const fileLabels = { pending: '待处理', in_flight: '处理中', verified: '已回读' }
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e))
const sorted = (rows: JobView[]) => [...rows].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

export function useExtractionHistory() {
  const [jobs, setJobs] = useState<JobView[]>([])
  const [error, setError] = useState('')
  const [sequence, setSequence] = useState(0)
  const latest = useRef(new Map<string, { job: JobView; order: number }>())
  const clock = useRef(0)
  useEffect(() => {
    let live = true
    try {
      const off = onExtractionJob((job) => {
        if (!live) return
        const previous = latest.current.get(job.id)
        if (previous && previous.job.updatedAt > job.updatedAt) return
        latest.current.set(job.id, { job, order: ++clock.current })
        setJobs((old) => sorted([job, ...old.filter((item) => item.id !== job.id)]))
        setError('')
      })
      return () => {
        live = false
        off?.()
      }
    } catch (e) {
      void Promise.resolve().then(() => {
        if (live) setError(reason(e))
      })
      return () => {
        live = false
      }
    }
  }, [])
  useEffect(() => {
    let live = true
    const start = clock.current
    void Promise.resolve()
      .then(listExtractionJobs)
      .then((rows) => {
        if (!live) return
        const merged = new Map(rows.map((row) => [row.id, row]))
        for (const [id, { job, order }] of latest.current) {
          const saved = merged.get(id)
          if (order > start || (saved && job.updatedAt >= saved.updatedAt)) merged.set(id, job)
        }
        setJobs(sorted([...merged.values()]))
        setError('')
      })
      .catch((e) => {
        if (live) setError(reason(e))
      })
    return () => {
      live = false
    }
  }, [sequence])
  return { jobs, error, refresh: () => setSequence((n) => n + 1) }
}
export function JobCard({ job, onImport, onRefresh }: { job: JobView; onImport: () => void; onRefresh: () => void }) {
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState('')
  const control = async (type: 'retry' | 'pause') => {
    setPending(true)
    setMessage('')
    try {
      await (type === 'retry' ? retryExtractionJob(job.id) : pauseExtractionJob(job.id))
      setMessage(type === 'retry' ? '已提交恢复请求，请以任务更新为准。' : '已请求暂停，请等待当前步骤安全结束。')
      onRefresh()
    } catch (e) {
      setMessage(reason(e))
    } finally {
      setPending(false)
    }
  }
  const current = job.files.find((f) => f.index === job.currentFileIndex)
  const verified = job.files.filter((f) => f.status === 'verified')
  const metrics = { chunks: '分块', knowledge: '知识', entities: '实体', vectors: '向量', relations: '关系' } as const
  return (
    <article className={styles.processCard}>
      <div className={styles.sectionHead}>
        <h3>{job.name}</h3>
        <span className={styles.badge}>{labels[job.status]}</span>
      </div>
      <p>
        {stages[job.stage]} · 已回读 {job.verifiedFiles} / {job.totalFiles} 个文件
      </p>
      <progress value={job.verifiedFiles} max={Math.max(job.totalFiles, 1)} aria-label="已回读文件数" />
      <div className={styles.metrics}>
        {(Object.keys(metrics) as (keyof typeof metrics)[]).map((k) => {
          const values = verified.map((f) => f.stats?.[k])
          return (
            <div key={k}>
              <small>{metrics[k]}</small>
              <strong>
                {values.length && values.every((v): v is number => typeof v === 'number')
                  ? values.reduce((a, b) => a + b, 0)
                  : '未上报'}
              </strong>
            </div>
          )
        })}
      </div>
      {job.recipe && (
        <p>
          构建：
          {job.recipe.buildMode === 'knowledge' ? '仅知识' : job.recipe.buildMode === 'full' ? '完整萃取' : '未记载'} ·
          切片 {job.recipe.granularity || '未记载'} · 向量模型 {job.recipe.model || '未记载'} · 维度{' '}
          {job.recipe.dimension ?? '未记载'}
          {job.recipe.tags?.length ? ' · ' + job.recipe.tags.join('、') : ''}
        </p>
      )}
      {current && <p>当前文件：{current.name}</p>}
      {job.cancelRequested && <p>已请求暂停，尚未报告已暂停。</p>}
      {job.lastError && <p className={styles.problem}>{job.lastError}</p>}
      {job.status === 'needs_rebuild' && (
        <p>检查点与实际引擎状态不一致。保留此记录，请重新选择原件并使用新库名，不自动删除旧库。</p>
      )}
      <details>
        <summary>文件与检查点</summary>
        <p>
          任务 {job.id} · 配置 {job.configVersion} · 最近更新 {new Date(job.updatedAt).toLocaleString('zh-CN')}
        </p>
        <ul>
          {job.files.map((f) => (
            <li key={f.index}>
              {f.name} · {fileLabels[f.status]}
              {f.verifiedAt ? ' · ' + new Date(f.verifiedAt).toLocaleString('zh-CN') : ''}
            </li>
          ))}
        </ul>
      </details>
      {!!job.events?.length && (
        <details>
          <summary>实际阶段记录（{job.events.length}）</summary>
          <ol>
            {job.events.map((event, i) => (
              <li key={i}>
                <time>{new Date(event.at).toLocaleTimeString('zh-CN')}</time> · {event.message}
              </li>
            ))}
          </ol>
        </details>
      )}
      <div className={styles.actions}>
        {['queued', 'running'].includes(job.status) && (
          <button disabled={pending || job.cancelRequested} onClick={() => control('pause')}>
            暂停任务
          </button>
        )}
        {['paused', 'interrupted', 'failed'].includes(job.status) && (
          <button disabled={pending} onClick={() => control('retry')}>
            核对检查点并继续
          </button>
        )}
        {job.status === 'needs_rebuild' && <button onClick={onImport}>新建萃取任务</button>}
      </div>
      {message && <small role="status">{message}</small>}
    </article>
  )
}

export function ExtractionHistory({
  data,
  onSelect,
  onImport,
}: {
  data: ReturnType<typeof useExtractionHistory>
  onSelect: (job: JobView) => void
  onImport: () => void
}) {
  return (
    <section className={styles.panel}>
      <div className={styles.sectionHead}>
        <h2>萃取历史</h2>
        <button onClick={data.refresh}>刷新记录</button>
      </div>
      <p>来自本机引擎作业记录；已回读的检查点与正在处理的文件分别展示。</p>
      {data.error && <p role="alert">{data.error}</p>}
      {!data.jobs.length && !data.error && <p>还没有登记的萃取任务。</p>}
      <div className={styles.list}>
        {data.jobs.map((job) => (
          <div key={job.id}>
            <button className={styles.jobSelect} onClick={() => onSelect(job)}>
              在右侧跟踪此任务
            </button>
            <JobCard job={job} onImport={onImport} onRefresh={data.refresh} />
          </div>
        ))}
      </div>
    </section>
  )
}
