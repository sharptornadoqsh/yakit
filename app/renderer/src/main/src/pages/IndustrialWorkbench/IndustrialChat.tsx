import { AIChatWindowFrame } from '../ai-agent/aiChatWelcome/AIChatWindowFrame'
import { AIChatInputFrame, QSInputTextarea } from '../ai-agent/template/AIChatInputFrame'
import nativeInput from '../ai-agent/template/template.module.scss'
import type { TextAreaRef } from 'antd/lib/input/TextArea'
import { YakitButton } from '@/components/yakitUI/YakitButton/YakitButton'
import { ArrowUpOutlined } from '@yakit-libs/yakit-ui-icons/outline'
import { useEffect, useRef, useState } from 'react'
import { getScenario } from './scenarioCatalog'
import { activeModelName } from './engineAdapter'
import IndustrialResourcePicker, { type ResourceTab } from './IndustrialResourcePicker'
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
  configureModel: () => void
  setReuseReviewed: (reuse: boolean) => void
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
  configureModel,
  setReuseReviewed,
}: ChatProps) {
  const [draft, setDraft] = useState('')
  const [mode, setMode] = useState<'question' | 'workflow'>('question')
  const [useModel, setUseModel] = useState(false)
  const [modelName, setModelName] = useState('')
  useEffect(() => {
    let generation = 0
    const refresh = () => {
      const id = ++generation
      void Promise.resolve()
        .then(activeModelName)
        .then(
          (name) => {
            if (id === generation) setModelName(name)
          },
          () => {
            if (id === generation) setModelName('')
          },
        )
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      generation++
      window.removeEventListener('focus', refresh)
    }
  }, [])
  const [picker, setPicker] = useState<ResourceTab | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const composer = useRef<HTMLDivElement>(null)
  const draftInput = useRef<TextAreaRef>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const messages = session.messages || []
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [messages.length])
  useEffect(() => {
    if (!picker) return
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !composer.current?.contains(event.target)) setPicker(null)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [picker])
  const closePicker = () => {
    setPicker(null)
    draftInput.current?.focus()
  }
  const consumeMention = () => setDraft((value) => value.replace(/@$/, ''))
  const submit = () => {
    const query = draft.trim()
    if (disabled || (!query && mode === 'question')) return
    setDraft('')
    setPicker(null)
    send(query || '按本批已核定范围执行工艺卡流程。', mode, useModel)
  }
  return (
    <section className={styles.chat} aria-label="工艺对话">
      <AIChatWindowFrame
        title="Memfit AI Agent"
        suggestions={
          <div className={styles.sceneIntro}>
            <span className={styles.kicker}>工控场景 · 图纸与工艺</span>
            <p>选知识库查依据，或附上图纸按件制卡。输入 @ 可以引用本批资源。</p>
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
        }
        transcript={
          messages.length ? (
            <div ref={scroller} className={styles.transcript} role="log" aria-label="本批对话" aria-live="polite">
              {' '}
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
                  {m.model && <small>生成时配置的模型：{m.model}</small>}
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
          ) : undefined
        }
        composer={
          <div ref={composer} className={styles.composerHost}>
            {picker && (
              <IndustrialResourcePicker
                tab={picker}
                onTab={setPicker}
                session={session}
                libraries={libraries}
                disabled={disabled}
                pickScene={(id) => {
                  consumeMention()
                  pickScene(id)
                }}
                toggleLibrary={(id) => {
                  consumeMention()
                  toggleLibrary(id)
                }}
                pickFiles={() => {
                  consumeMention()
                  fileInput.current?.click()
                }}
                openKnowledge={() => action('knowledge')}
                close={closePicker}
              />
            )}
            <form
              className={nativeInput['ai-chat-textarea']}
              data-ai-input-card
              onSubmit={(e) => {
                e.preventDefault()
                submit()
              }}
            >
              <div className={nativeInput['input-with-summary']}>
                <AIChatInputFrame
                  summary={
                    <>
                      {' '}
                      <div className={styles.tokens}>
                        <button
                          type="button"
                          aria-expanded={picker !== null}
                          onClick={() => setPicker((p) => (p ? null : 'scene'))}
                        >
                          @ 引用资源
                        </button>
                        <button
                          type="button"
                          disabled={disabled || !!session.flow}
                          aria-expanded={picker === 'scene'}
                          onClick={() => setPicker((p) => (p === 'scene' ? null : 'scene'))}
                        >
                          场景 · {session.scene ? getScenario(session.scene).title : '选择场景'}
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
                      {!!session.drawings.length && (
                        <div className={styles.tokens}>
                          {session.drawings.map((f, i) => (
                            <span key={i}>图纸 · {f.name}</span>
                          ))}
                        </div>
                      )}
                    </>
                  }
                  editor={
                    <label className={styles.composeLabel}>
                      <span className={styles.srOnly}>工艺消息</span>
                      <QSInputTextarea
                        ref={draftInput}
                        aria-label="工艺消息"
                        value={draft}
                        onChange={(e) => {
                          setDraft(e.target.value)
                          if (e.target.value.endsWith('@')) setPicker('scene')
                        }}
                        placeholder={
                          mode === 'question'
                            ? '询问材料、图号或条款；发送前请选择知识库…'
                            : '描述本批制卡任务，按已核定范围执行…'
                        }
                        onKeyDown={(e) => {
                          if (
                            e.key === 'Enter' &&
                            !e.shiftKey &&
                            !e.nativeEvent.isComposing &&
                            e.nativeEvent.keyCode !== 229
                          ) {
                            e.preventDefault()
                            submit()
                          }
                        }}
                      />
                    </label>
                  }
                  controls={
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
                      <button
                        type="button"
                        disabled={disabled || !!session.flow}
                        onClick={() => fileInput.current?.click()}
                      >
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
                          使用大模型回答
                        </label>
                      )}
                      {mode === 'workflow' && (
                        <label>
                          <span className={styles.srOnly}>工艺引用复核方式</span>
                          <select
                            value={session.reuseReviewed === false ? 'manual' : 'reviewed'}
                            disabled={disabled}
                            onChange={(e) => setReuseReviewed(e.target.value === 'reviewed')}
                          >
                            <option value="reviewed">复核后复用已核准引用</option>
                            <option value="manual">逐项人工核对</option>
                          </select>
                        </label>
                      )}
                      <button
                        type="button"
                        aria-haspopup="dialog"
                        aria-label="配置大模型"
                        title={modelName ? 'Memfit 当前配置：' + modelName : '打开 Memfit 原生模型设置'}
                        onClick={() => {
                          setPicker(null)
                          configureModel()
                        }}
                      >
                        {modelName || '配置大模型'}
                      </button>
                    </div>
                  }
                  actions={
                    <YakitButton
                      htmlType="submit"
                      aria-label="发送"
                      icon={<ArrowUpOutlined />}
                      radius={9999}
                      disabled={disabled || (!draft.trim() && mode === 'question')}
                    />
                  }
                />
              </div>
            </form>
          </div>
        }
      />
    </section>
  )
}
