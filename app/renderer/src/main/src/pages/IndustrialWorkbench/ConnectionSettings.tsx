import { useEffect, useState } from 'react'
import { getEmbeddingSettings, setEmbeddingSettings, testEmbedding } from './engineAdapter'
import type { EmbeddingSettings } from './industrialServices'
import common from './IndustrialWorkbench.module.scss'
import styles from './ConnectionSettings.module.scss'

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e))
const fieldsOf = (s?: EmbeddingSettings) => ({
  mode: s?.mode === 'engine' ? ('engine' as const) : ('custom' as const),
  baseUrl: s?.baseUrl || '',
  model: s?.model || '',
  dimension: s?.mode === 'custom' ? String(s.dimension) : '',
  revision: s?.revision || '',
  apiKey: '',
  clear: false,
})

// 生成模型由原生设置管理；这里的参数仅用于知识库的索引与查询。
export function ConnectionSettings() {
  const [saved, setSaved] = useState<EmbeddingSettings>()
  const [fields, setFields] = useState(fieldsOf())
  const [attempt, reload] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let live = true
    getEmbeddingSettings()
      .then(
        (s) => {
          if (live) {
            setSaved(s)
            setFields(fieldsOf(s))
          }
        },
        (e) => {
          if (live) setError('读取失败：' + reason(e))
        },
      )
      .finally(() => {
        if (live) setBusy(false)
      })
    return () => {
      live = false
    }
  }, [attempt])
  const custom = fields.mode === 'custom'
  const dirty = JSON.stringify(fields) !== JSON.stringify(fieldsOf(saved))
  const edit = (v: Partial<typeof fields>) => {
    setFields((old) => ({ ...old, ...v }))
    setError('')
    setNotice('')
  }
  const save = async () => {
    if (!dirty || !saved || busy) return
    const changed =
      fields.baseUrl.trim() !== saved.baseUrl ||
      fields.model.trim() !== saved.model ||
      Number(fields.dimension) !== saved.dimension ||
      fields.revision.trim() !== saved.revision
    if (custom && saved.hasKey && changed && !fields.apiKey && !fields.clear) {
      setError('配置绑定已变更。请重新输入密钥，或选择不使用密钥。')
      return
    }
    setError('')
    setNotice('')
    setBusy(true)
    try {
      const s = await setEmbeddingSettings(
        custom
          ? {
              mode: 'custom',
              baseUrl: fields.baseUrl.trim(),
              model: fields.model.trim(),
              dimension: Number(fields.dimension),
              revision: fields.revision.trim(),
              ...(fields.apiKey
                ? { apiKey: fields.apiKey }
                : fields.clear || changed || !saved.hasKey
                ? { apiKey: null }
                : {}),
            }
          : { mode: 'engine', baseUrl: '', model: '', dimension: 0 },
      )
      setSaved(s)
      setFields(fieldsOf(s))
      setNotice('嵌入配置已保存。')
    } catch (e) {
      setError('保存失败：' + reason(e))
    } finally {
      setBusy(false)
    }
  }
  const test = async () => {
    if (busy || dirty || saved?.mode !== 'custom') return
    setError('')
    setNotice('')
    setBusy(true)
    try {
      const r = await testEmbedding()
      setNotice('向量测试通过：' + r.model + '，返回 ' + r.dimension + ' 维向量。')
    } catch (e) {
      setError('连接测试失败：' + reason(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className={styles.settings} aria-label="嵌入模型设置">
      <p>嵌入模型用于建索引和检索，不会替代聊天模型。已建库仍使用建库时绑定的配置。</p>
      {saved && (
        <form
          className={styles.form}
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <fieldset disabled={busy}>
            <legend>嵌入模型（Embedding）</legend>
            <label>
              配置来源
              <select
                value={fields.mode}
                onChange={(e) => edit({ mode: e.target.value as typeof fields.mode, apiKey: '', clear: false })}
              >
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
                      required
                      type="url"
                      placeholder="服务基础地址（含 /v1）"
                      value={fields.baseUrl}
                      onChange={(e) => edit({ baseUrl: e.target.value })}
                    />
                  </label>
                  <label>
                    模型名称
                    <input
                      required
                      maxLength={200}
                      value={fields.model}
                      onChange={(e) => edit({ model: e.target.value })}
                    />
                  </label>
                  <label>
                    向量维度
                    <input
                      required
                      type="number"
                      min={1}
                      max={16384}
                      value={fields.dimension}
                      onChange={(e) => edit({ dimension: e.target.value })}
                    />
                  </label>
                  <label>
                    服务修订（选填）
                    <input
                      maxLength={128}
                      value={fields.revision}
                      onChange={(e) => edit({ revision: e.target.value })}
                    />
                  </label>
                  <label>
                    API 密钥（选填）
                    <input
                      type="password"
                      maxLength={4096}
                      disabled={fields.clear}
                      autoComplete="off"
                      placeholder={saved.hasKey ? '同一配置留空保留' : '仅服务需要时填写'}
                      value={fields.apiKey}
                      onChange={(e) => edit({ apiKey: e.target.value })}
                    />
                  </label>
                  {saved.hasKey && (
                    <label className={styles.check}>
                      <input
                        type="checkbox"
                        checked={fields.clear}
                        onChange={(e) => edit({ clear: e.target.checked, apiKey: '' })}
                      />
                      不使用密钥
                    </label>
                  )}
                </div>
                <small>建库时文档片段、检索时问题文本会发送至所选服务。连接测试只发送短文本。</small>
              </>
            ) : (
              <p>建库和向量服务由引擎管理，请在创建知识库时核验结果。</p>
            )}
            <div className={styles.actions}>
              <button className={common.primary} type="submit" disabled={!dirty}>
                保存嵌入模型配置
              </button>
              {custom && (
                <button type="button" disabled={dirty || saved.mode !== 'custom'} onClick={() => void test()}>
                  测试嵌入模型连接
                </button>
              )}
            </div>
          </fieldset>
        </form>
      )}
      {busy && <p role="status">正在处理嵌入配置…</p>}
      {notice && <p role="status">{notice}</p>}
      {error && (
        <div role="alert">
          {error}{' '}
          {!saved && (
            <button
              onClick={() => {
                setError('')
                setBusy(true)
                reload((n) => n + 1)
              }}
            >
              重新读取配置
            </button>
          )}
        </div>
      )}
    </section>
  )
}
