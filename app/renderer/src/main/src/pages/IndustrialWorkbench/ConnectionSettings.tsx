import { useEffect, useState } from 'react'
import {
  getChatSettings,
  getEmbeddingSettings,
  setChatSettings,
  setEmbeddingSettings,
  testChat,
  testEmbedding,
} from './engineAdapter'
import type { ChatSettings, EmbeddingSettings } from './industrialServices'
import common from './IndustrialWorkbench.module.scss'
import styles from './ConnectionSettings.module.scss'

export type ModelSection = 'chat' | 'embedding'
type SavedModel = Omit<EmbeddingSettings, 'mode' | 'dimension' | 'revision' | 'profileId'> & {
  mode: 'none' | 'engine' | 'custom'
  dimension?: number
  revision?: string
  useEngine?: boolean
}
const choices = {
  chat: { title: '大语言模型（LLM）', purpose: '生成工艺回答、提取知识' },
  embedding: { title: '嵌入模型（Embedding）', purpose: '为知识库建索引、按语义检索' },
}
function chatView(value: ChatSettings): SavedModel {
  return { ...value, mode: value.source === 'workbench' ? 'custom' : value.source }
}
function embeddingView(value: EmbeddingSettings): SavedModel {
  return { ...value, mode: value.mode === 'unconfigured' ? 'none' : value.mode }
}
function initialFields(saved?: SavedModel) {
  const custom = saved?.mode === 'custom' ? saved : undefined
  return {
    mode: saved?.mode === 'engine' || saved?.useEngine ? 'engine' : 'custom',
    baseUrl: custom?.baseUrl || '',
    model: custom?.model || '',
    dimension: custom?.dimension ? String(custom.dimension) : '',
    revision: custom?.revision || '',
    key: '',
    removeKey: false,
  }
}
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

function useModelSettings(section: ModelSection) {
  const chat = section === 'chat'
  const [saved, setSaved] = useState<SavedModel>()
  const [fields, setFields] = useState(initialFields())
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState('正在读取配置…')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let live = true
    async function load() {
      try {
        const value = chat ? chatView(await getChatSettings()) : embeddingView(await getEmbeddingSettings())
        if (live) {
          setSaved(value)
          setFields(initialFields(value))
        }
      } catch (e) {
        if (live) setError('读取配置失败：' + reason(e))
      } finally {
        if (live) setBusy('')
      }
    }
    void load()
    return () => {
      live = false
    }
  }, [chat, attempt])

  const baseline = initialFields(saved)
  const custom = fields.mode === 'custom'
  const dirty =
    fields.mode !== baseline.mode ||
    (custom &&
      (fields.baseUrl.trim() !== baseline.baseUrl ||
        fields.model.trim() !== baseline.model ||
        fields.dimension !== baseline.dimension ||
        fields.revision.trim() !== baseline.revision ||
        !!fields.key ||
        fields.removeKey))
  const retainedKey = saved?.mode === 'custom' && saved.hasKey
  const changedBinding =
    saved &&
    (fields.baseUrl.trim() !== saved.baseUrl ||
      (!chat &&
        (fields.model.trim() !== saved.model ||
          Number(fields.dimension) !== saved.dimension ||
          fields.revision.trim() !== saved.revision)))
  function edit(values: Partial<typeof fields>) {
    setFields((old) => ({ ...old, ...values }))
    setNotice('')
    setError('')
  }
  async function save() {
    if (!saved || !dirty || busy) return
    setNotice('')
    setError('')
    if (custom && retainedKey && changedBinding && !fields.key && !fields.removeKey) {
      setError('配置绑定已变更。请重新输入此配置的密钥，或选择“不使用密钥”。')
      return
    }
    setBusy('正在保存配置…')
    try {
      const input = {
        baseUrl: fields.baseUrl.trim(),
        model: fields.model.trim(),
        ...(fields.key
          ? { apiKey: fields.key }
          : retainedKey && !changedBinding && !fields.removeKey
            ? {}
            : { apiKey: null }),
      }
      const value = chat
        ? chatView(await setChatSettings(custom ? { ...input, useEngine: false } : { useEngine: true }))
        : embeddingView(
            await setEmbeddingSettings(
              custom
                ? { ...input, mode: 'custom', dimension: Number(fields.dimension), revision: fields.revision.trim() }
                : { mode: 'engine', baseUrl: '', model: '', dimension: 0 },
            ),
          )
      setSaved(value)
      setFields(initialFields(value))
      setNotice(
        value.mode === 'none'
          ? '已切换为跟随引擎；暂未找到可用的引擎大语言模型。'
          : value.mode === 'engine' && !chat
            ? '已保存：向量生成由引擎管理。'
            : '配置已保存，尚未测试连接。',
      )
    } catch (e) {
      setError('保存失败：' + reason(e))
    } finally {
      setBusy('')
    }
  }
  async function test() {
    if (dirty || busy || !saved || saved.mode === 'none' || (!chat && saved.mode !== 'custom')) return
    setBusy('正在使用短文本测试…')
    setError('')
    setNotice('')
    try {
      if (chat) setNotice('聊天测试通过：' + (await testChat()).model + ' 已返回文本。')
      else {
        const result = await testEmbedding()
        setNotice('向量测试通过：' + result.model + '，返回 ' + result.dimension + ' 维向量。')
      }
    } catch (e) {
      setError('连接测试失败：' + reason(e))
    } finally {
      setBusy('')
    }
  }
  function retry() {
    setBusy('正在读取配置…')
    setError('')
    setAttempt((n) => n + 1)
  }
  return { saved, fields, busy, error, notice, dirty, retainedKey, changedBinding, edit, retry, save, test }
}

export function ConnectionSettings({
  section,
  onSectionChange,
}: {
  section: ModelSection
  onSectionChange: (value: ModelSection) => void
}) {
  const chat = useModelSettings('chat')
  const embedding = useModelSettings('embedding')
  const states = { chat, embedding }
  const state = states[section]
  const { saved, fields, dirty, busy, edit } = state
  const custom = fields.mode === 'custom'
  const isChat = section === 'chat'
  const label = isChat ? '大语言模型' : '嵌入模型'
  return (
    <section className={styles.settings} aria-label="模型连接设置">
      <div className={styles.choices} role="group" aria-label="模型类型">
        {(['chat', 'embedding'] as const).map((key) => {
          const { saved: value, dirty: modified, error: failed } = states[key]
          const status = modified
            ? '未保存'
            : !value
              ? failed
                ? '读取失败'
                : '读取中'
              : value.mode === 'none'
                ? value.useEngine
                  ? '等待引擎模型'
                  : '未配置'
                : value.mode === 'engine'
                  ? '跟随引擎'
                  : '已配置'
          return (
            <button
              key={key}
              type="button"
              aria-pressed={section === key}
              aria-label={choices[key].title}
              onClick={() => onSectionChange(key)}
            >
              <strong>{choices[key].title}</strong>
              <small>{choices[key].purpose}</small>
              <span className={styles.tag}>{status}</span>
            </button>
          )
        })}
      </div>
      {saved && (
        <form
          key={section}
          className={styles.form}
          aria-label={label + '设置'}
          onSubmit={(e) => {
            e.preventDefault()
            void state.save()
          }}
        >
          <fieldset disabled={!!busy}>
            <legend>{label}连接</legend>
            <label>
              配置来源
              <select value={fields.mode} onChange={(e) => edit({ mode: e.target.value, key: '', removeKey: false })}>
                <option value="custom">自定义 OpenAI 兼容服务</option>
                <option value="engine">跟随引擎配置</option>
              </select>
            </label>
            {custom ? (
              <>
                <div className={styles.fields}>
                  <label>
                    服务地址
                    <input
                      type="url"
                      placeholder={isChat ? 'http://127.0.0.1:8000/v1' : 'http://127.0.0.1:8001/v1'}
                      value={fields.baseUrl}
                      onChange={(e) => edit({ baseUrl: e.target.value })}
                      required
                    />
                  </label>
                  <label>
                    模型名称
                    <input
                      placeholder="填写服务实际部署的模型 ID"
                      maxLength={200}
                      value={fields.model}
                      onChange={(e) => edit({ model: e.target.value })}
                      required
                    />
                  </label>
                  {!isChat && (
                    <>
                      <label>
                        向量维度
                        <input
                          type="number"
                          min={1}
                          max={16384}
                          step={1}
                          required
                          placeholder="与模型实际输出一致"
                          value={fields.dimension}
                          onChange={(e) => edit({ dimension: e.target.value })}
                        />
                      </label>
                      <label>
                        服务修订（选填）
                        <input
                          maxLength={128}
                          placeholder="用于区分不同版本的索引"
                          value={fields.revision}
                          onChange={(e) => edit({ revision: e.target.value })}
                        />
                      </label>
                    </>
                  )}
                  <label>
                    API 密钥（选填）
                    <input
                      type="password"
                      autoComplete="off"
                      disabled={fields.removeKey}
                      maxLength={4096}
                      value={fields.key}
                      placeholder={
                        state.retainedKey && !state.changedBinding ? '已保存，留空保留' : '服务不要求鉴权时留空'
                      }
                      onChange={(e) => edit({ key: e.target.value })}
                    />
                  </label>
                  {state.retainedKey && (
                    <label className={styles.check}>
                      <input
                        type="checkbox"
                        checked={fields.removeKey}
                        onChange={(e) => edit({ removeKey: e.target.checked, key: '' })}
                      />
                      不使用密钥（清除该配置的密钥）
                    </label>
                  )}
                </div>
                <p>
                  填写本机或内网服务的基础地址，工作台将调用 <code>{isChat ? '/chat/completions' : '/embeddings'}</code>
                  。
                  {isChat
                    ? '仅查原文不会调用大语言模型。'
                    : '新建索引绑定此配置。语义检索按知识库原绑定生成查询向量；未绑定自定义模型时，不会用这里的模型查询旧库。'}
                </p>
              </>
            ) : (
              <p>
                {isChat
                  ? saved.mode === 'engine'
                    ? '当前引擎模型：' + saved.model + ' · ' + saved.baseUrl
                    : '使用引擎中已有的内网聊天服务。若没有可用服务，仍可查阅原文。'
                  : '向量生成由引擎管理，默认服务可能联网；此模式不支持独立向量测试。创建知识库时，生成和向量均由引擎负责。'}
              </p>
            )}
            <div className={styles.actions}>
              <button type="submit" className={common.primary} disabled={!dirty}>
                保存{label}配置
              </button>
              {(isChat || custom) && (
                <button
                  type="button"
                  disabled={dirty || saved.mode === 'none' || (!isChat && saved.mode !== 'custom')}
                  onClick={() => void state.test()}
                >
                  测试{label}连接
                </button>
              )}
            </div>
          </fieldset>
          <small>
            {dirty
              ? '有未保存的更改。'
              : saved.mode === 'none'
                ? saved.useEngine
                  ? '已选择跟随引擎，暂未找到可用聊天服务。'
                  : '尚无可用配置。'
                : '当前已保存：' + (saved.model || '引擎默认服务')}
            {(isChat || custom) && ' 连接测试只发送短文本，不使用业务资料。'}
          </small>
        </form>
      )}
      {state.error && (
        <div role="alert" className={styles.error}>
          {state.error}{' '}
          {!saved && (
            <button type="button" onClick={state.retry}>
              重新读取配置
            </button>
          )}
        </div>
      )}
      {(busy || state.notice) && <p role="status">{busy || state.notice}</p>}
    </section>
  )
}
