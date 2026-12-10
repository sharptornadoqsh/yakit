import { useEffect, useRef, useState } from 'react'
import { defaultScenario, getScenario, listScenarios } from './scenarioCatalog'
import type { WorkAction, WorkSession } from './sessionData'
import styles from './IndustrialWorkbench.module.scss'

export interface ChatProps {
  session: WorkSession
  libraries: { id: string; name: string }[]
  disabled: boolean
  pickScene: (id: string) => void
  toggleLibrary: (id: string) => void
  attach: (files: File[]) => void
  send: (text: string, mode: 'question' | 'workflow', useModel: boolean) => void
  action: (name: WorkAction) => void
}

const actionLabels: Record<WorkAction, string> = {
  scope: '核对图纸范围',
  tasks: '查看单件任务',
  knowledge: '管理知识资料',
  binding: '选择场景和知识库',
  'review-sheet': '导出核对单',
}
export default function IndustrialChat({
  session,
  libraries,
  disabled,
  pickScene,
  toggleLibrary,
  attach,
  send,
  action,
}: ChatProps) {
  const [draft, setDraft] = useState('')
  const [mode, setMode] = useState<'question' | 'workflow'>('question')
  const [useModel, setUseModel] = useState(false)
  const [picker, setPicker] = useState<'scene' | 'library' | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const messages = session.messages || []
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [messages.length])
  const scenes = () => {
    try {
      return listScenarios()
    } catch {
      return [defaultScenario]
    }
  }
  const submit = () => {
    const query = draft.trim()
    if (disabled || (!query && mode === 'question')) return
    setDraft('')
    setPicker(null)
    send(query || '按本批已核定范围执行工艺卡流程。', mode, useModel)
  }
  return (
    <section className={styles.chat} aria-label="工艺对话">
      <div ref={scroller} className={styles.transcript} role="log" aria-label="本批对话" aria-live="polite">
        {!messages.length && (
          <div className={styles.welcome}>
            <div className={styles.welcomeIcon} aria-hidden="true">
              工
            </div>
            <p className={styles.kicker}>工控 / 图纸与工艺</p>
            <h2>今天核对哪套图纸？</h2>
            <p>附上图纸，指定场景和知识库。你可以先查原文，也可以按件制卡。</p>
            <div className={styles.actions}>
              <button
                type="button"
                onClick={() => {
                  setMode('question')
                  setPicker('library')
                }}
              >
                从知识库找依据
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('workflow')
                  if (session.flow) action('tasks')
                  else fileInput.current?.click()
                }}
              >
                从图纸开始
              </button>
            </div>
          </div>
        )}
        {messages.map((m) => (
          <article key={m.id} className={m.role === 'user' ? styles.userBubble : styles.agentBubble}>
            <div className={styles.bubbleLabel}>
              {m.role === 'user'
                ? '我'
                : m.mode === 'sources'
                  ? '工艺助手 · 原文检索'
                  : m.mode === 'answer'
                    ? '工艺助手 · 所选库问答'
                    : '工艺助手 · 任务反馈'}
              <time dateTime={m.at}>
                {new Date(m.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
              </time>
            </div>
            <p>{m.text}</p>
            {m.role === 'user' && (m.scene || m.libraryIds?.length) && (
              <div className={styles.tokens}>
                {m.scene && <span>@{getScenario(m.scene).title || m.scene}</span>}
                {m.libraryIds?.map((id) => (
                  <span key={id}>@{libraries.find((l) => l.id === id)?.name || id}</span>
                ))}
              </div>
            )}
            {m.model && <small>回答模型：{m.model}</small>}
            {(m.attachments?.length || 0) > 0 && <small>随本批引用：{m.attachments?.join('、')}</small>}
            {m.sources?.map((s, i) => (
              <details key={s.libraryId + ':' + s.id} className={styles.citation}>
                <summary>
                  [{i + 1}] {s.title || '知识条目'} · {s.page ? '第 ' + s.page + ' 页' : '未提供页码'}
                </summary>
                <small>
                  库 {s.libraryId} / 条目 {s.id}；检索命中不等于工程批准
                </small>
                <p>{s.text}</p>
              </details>
            ))}
            {!!m.actions?.length && (
              <div className={styles.actions}>
                {m.actions.map((name) => (
                  <button type="button" key={name} onClick={() => action(name)}>
                    {actionLabels[name]}
                  </button>
                ))}
              </div>
            )}
          </article>
        ))}
      </div>
      <form
        className={styles.composer}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className={styles.tokens}>
          <button
            type="button"
            disabled={disabled || !!session.flow}
            aria-expanded={picker === 'scene'}
            onClick={() => setPicker((p) => (p === 'scene' ? null : 'scene'))}
          >
            @{session.scene ? getScenario(session.scene).title : '选择场景'}
          </button>
          <button
            type="button"
            disabled={disabled}
            aria-expanded={picker === 'library'}
            onClick={() => setPicker((p) => (p === 'library' ? null : 'library'))}
          >
            @
            {session.libraryIds.length
              ? session.libraryIds.map((id) => libraries.find((l) => l.id === id)?.name || id).join('、')
              : '选择知识库'}
          </button>
        </div>
        {picker && (
          <div className={styles.mentionPanel} aria-label={picker === 'scene' ? '场景选择' : '知识库选择'}>
            {picker === 'scene' ? (
              scenes().map((s) => (
                <button
                  type="button"
                  key={s.id}
                  disabled={disabled || !!session.flow}
                  onClick={() => {
                    pickScene(s.id)
                    setDraft((value) => value.replace(/@$/, ''))
                    setPicker(null)
                  }}
                >
                  {s.title} · 修订 {s.revision}
                </button>
              ))
            ) : (
              <>
                {libraries.map((l) => (
                  <label key={l.id}>
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={session.libraryIds.includes(l.id)}
                      onChange={() => {
                        toggleLibrary(l.id)
                        setDraft((value) => value.replace(/@$/, ''))
                      }}
                    />
                    {l.name}
                  </label>
                ))}
                {!libraries.length && (
                  <button type="button" onClick={() => action('knowledge')}>
                    还没有可选知识库，打开资料导入
                  </button>
                )}
              </>
            )}
          </div>
        )}
        <label className={styles.composeLabel}>
          <span className={styles.srOnly}>工艺消息</span>
          <textarea
            rows={3}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value)
              if (e.target.value.endsWith('@')) setPicker('library')
            }}
            placeholder={
              mode === 'question' ? '询问材料、图号或条款；发送前请选择知识库…' : '描述本批制卡任务，按已核定范围执行…'
            }
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                submit()
              }
            }}
          />
        </label>
        {!!session.drawings.length && (
          <div className={styles.tokens}>
            {session.drawings.map((f, i) => (
              <span key={i}>图纸 · {f.name}</span>
            ))}
          </div>
        )}
        <div className={styles.composeFooter}>
          <input
            ref={fileInput}
            hidden
            type="file"
            aria-label="对话附件"
            accept=".pdf,.json"
            multiple
            disabled={disabled || !!session.flow}
            onChange={(e) => {
              const files = Array.from(e.target.files || [])
              e.target.value = ''
              attach(files)
            }}
          />
          <button type="button" disabled={disabled || !!session.flow} onClick={() => fileInput.current?.click()}>
            ＋ 附件
          </button>
          <label>
            <span className={styles.srOnly}>发送方式</span>
            <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              <option value="question">所选库问答</option>
              <option value="workflow">执行工艺流程</option>
            </select>
          </label>
          {mode === 'question' && (
            <label className={styles.modelToggle}>
              <input type="checkbox" checked={useModel} onChange={(e) => setUseModel(e.target.checked)} />
              使用引擎聊天模型
            </label>
          )}
          <button className={styles.primary} disabled={disabled || (!draft.trim() && mode === 'question')}>
            发送
          </button>
        </div>
      </form>
    </section>
  )
}
