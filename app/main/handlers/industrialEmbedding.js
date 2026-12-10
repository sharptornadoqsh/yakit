const http = require('node:http')
const https = require('node:https')
const dns = require('node:dns').promises
const net = require('node:net')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')

const ENGINE_PROFILE = createHash('sha256').update('industrial:engine-managed:v1').digest('hex')
const emptySettings = {
  mode: 'unconfigured',
  baseUrl: '',
  model: '',
  revision: '',
  dimension: 1024,
  hasKey: false,
  profileId: '',
}

function privateAddress(raw) {
  const ip = raw.toLowerCase().replace(/^\[|\]$/g, '')
  if (net.isIP(ip) === 6) return ip === '::1' || /^(fc|fd)/.test(ip)
  if (net.isIP(ip) !== 4) return false
  const [a, b] = ip.split('.').map(Number)
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

function endpoint(input, operation) {
  if (!['embeddings', 'chat/completions'].includes(operation)) throw new Error('未知的模型服务操作。')
  let u
  try {
    u = new URL(input)
  } catch {
    throw new Error('请输入完整的本机或内网 HTTP(S) 服务地址。')
  }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) {
    throw new Error('模型地址仅接受 HTTP(S)，不得内含凭据、查询参数或片段。')
  }
  let base = u.pathname.replace(/\/+$/, '')
  if (base.endsWith('/' + operation)) base = base.slice(0, -operation.length - 1)
  u.pathname = (base || '/v1') + '/' + operation
  return u
}

async function privateTarget(u, lookup = dns.lookup) {
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host)) {
    if (!privateAddress(host)) throw new Error('本模式只允许本机或内网地址，不会向公网发送资料。')
    return { address: host, family: net.isIP(host) }
  }
  let timer
  let rows
  try {
    rows = await Promise.race([
      lookup(host, { all: true }),
      new Promise((_, fail) => {
        timer = setTimeout(() => fail(new Error()), 5000)
      }),
    ])
  } catch {
    throw new Error('模型服务域名解析失败或超时。')
  } finally {
    clearTimeout(timer)
  }
  if (!rows?.length || rows.some((r) => !privateAddress(r.address)))
    throw new Error('模型服务未完全解析到本机或内网地址。')
  return rows.find((r) => r.family === 4) || rows[0]
}

/** 直接连接本次已检验的地址，保留原 Host 与 TLS 主机名；不使用系统代理、不跟随重定向。 */
async function privateJson(url, payload, key, timeout = 30000) {
  const target = await privateTarget(url)
  const bytes = Buffer.from(JSON.stringify(payload))
  if (bytes.length > 8 * 1024 * 1024) throw new Error('单次模型输入过大，请减小切片。')
  const tls = url.protocol === 'https:'
  return new Promise((resolve, reject) => {
    const req = (tls ? https : http).request(
      {
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port || (tls ? 443 : 80),
        path: url.pathname,
        method: 'POST',
        agent: false,
        autoSelectFamily: false,
        lookup: (_name, options, cb) => (options.all ? cb(null, [target]) : cb(null, target.address, target.family)),
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': bytes.length,
          ...(key ? { Authorization: 'Bearer ' + key } : {}),
        },
      },
      (res) => {
        const code = res.statusCode
        if (code < 200 || code >= 300) {
          res.resume()
          reject(
            new Error(
              code === 401 || code === 403
                ? `模型服务拒绝鉴权（HTTP ${code}），请检查密钥与权限。`
                : code >= 300 && code < 400
                  ? '模型服务返回重定向，未转发。'
                  : `模型服务返回 HTTP ${code}，请核对地址和模型名。`,
            ),
          )
          return
        }
        let size = 0
        const chunks = []
        res.on('data', (buf) => {
          size += buf.length
          if (size > 16 * 1024 * 1024) req.destroy(new Error('模型响应过大。'))
          else chunks.push(buf)
        })
        res.on('error', () => reject(new Error('模型响应传输中断。')))
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } catch {
            reject(new Error('模型服务未返回合法的 JSON。'))
          }
        })
      },
    )
    const timer = setTimeout(() => req.destroy(new Error('模型服务连接或响应超时。')), timeout)
    req.on('close', () => clearTimeout(timer))
    req.on('error', (err) =>
      reject(
        new Error(
          ['模型服务连接或响应超时。', '模型响应过大。'].includes(err.message)
            ? err.message
            : '连接内网模型服务失败，请检查地址、端口或 TLS 证书。',
        ),
      ),
    )
    req.end(bytes)
  })
}

function profileId(p) {
  return createHash('sha256')
    .update(JSON.stringify([p.baseUrl, p.model, p.revision, p.dimension]))
    .digest('hex')
}
function publicProfile(p) {
  return {
    mode: 'custom',
    baseUrl: p.baseUrl,
    model: p.model,
    dimension: p.dimension,
    revision: p.revision,
    hasKey: !!p.encryptedKey,
    profileId: profileId(p),
  }
}

function createEmbeddingService({ directory, safeStorage }) {
  const file = path.join(directory, 'embedding-profiles-v1.json')
  let serial = Promise.resolve()
  async function read() {
    try {
      const v = JSON.parse(await fs.readFile(file, 'utf8'))
      if (v.schema !== 1 || !v.profiles) throw Error()
      return v
    } catch (e) {
      if (e.code === 'ENOENT') return { schema: 1, selected: '', profiles: {} }
      throw new Error('向量配置文件无效；未使用默认服务代替。')
    }
  }
  function view(s) {
    if (!s.selected) return { ...emptySettings }
    if (s.selected === ENGINE_PROFILE) return { ...emptySettings, mode: 'engine', profileId: ENGINE_PROFILE }
    const p = s.profiles[s.selected]
    if (!p || profileId(p) !== s.selected) throw new Error('向量服务绑定已损坏。')
    return publicProfile(p)
  }
  function keyStorage() {
    if (
      !safeStorage?.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text')
    ) {
      throw new Error('系统密钥存储不可用。可使用无需密钥的内网服务，不会明文保存密钥。')
    }
    return safeStorage
  }
  function protect(raw, previous) {
    if (raw === null) return ''
    if (raw === undefined || raw === '') return previous || ''
    if (typeof raw !== 'string' || raw.length > 4096 || /[\r\n]/.test(raw)) throw new Error('密钥格式无效。')
    return keyStorage().encryptString(raw).toString('base64')
  }
  function reveal(p) {
    if (!p.encryptedKey) return ''
    try {
      return keyStorage().decryptString(Buffer.from(p.encryptedKey, 'base64'))
    } catch {
      throw new Error('读取系统保存的密钥失败，请在本机重新保存。')
    }
  }
  async function write(s) {
    await fs.mkdir(directory, { recursive: true })
    const tmp = file + '.' + randomUUID() + '.tmp'
    try {
      await fs.writeFile(tmp, JSON.stringify(s), { mode: 0o600 })
      await fs.rename(tmp, file)
    } finally {
      await fs.rm(tmp, { force: true })
    }
  }
  const save = (action) => {
    const next = serial.then(action)
    serial = next.catch(() => {})
    return next
  }
  async function update(params) {
    const s = await read()
    if (params?.mode === 'engine') s.selected = ENGINE_PROFILE
    else {
      if (params?.mode !== 'custom') throw new Error('请选择引擎默认或内网自定义服务。')
      const u = endpoint(params.baseUrl, 'embeddings')
      await privateTarget(u)
      if (
        typeof params.model !== 'string' ||
        !params.model.trim() ||
        params.model.length > 200 ||
        !Number.isInteger(params.dimension) ||
        params.dimension < 1 ||
        params.dimension > 16384 ||
        (params.revision != null && (typeof params.revision !== 'string' || params.revision.length > 128))
      )
        throw new Error('请填写模型名和有效向量维度（1～16384）。')
      const p = {
        baseUrl: u.href.slice(0, -'/embeddings'.length),
        model: params.model.trim(),
        revision: params.revision?.trim() || '',
        dimension: params.dimension,
      }
      const id = profileId(p)
      p.encryptedKey = protect(params.apiKey, s.profiles[id]?.encryptedKey)
      s.profiles[id] = p
      s.selected = id
    }
    await write(s)
    return view(s)
  }
  const getSettings = async () => view(await read())
  async function openProvider(id) {
    const s = await read()
    id = id || s.selected
    if (id === ENGINE_PROFILE) throw new Error('向量服务由引擎管理；工作台只支持独立测试自定义内网服务。')
    const p = s.profiles[id]
    if (!p || profileId(p) !== id) throw new Error('未找到与该库匹配的内网 Embedding 配置，请在模型与连接中设置。')
    const url = endpoint(p.baseUrl, 'embeddings')
    const key = reveal(p)
    return {
      ...publicProfile(p),
      embed: async (input) => {
        if (
          !Array.isArray(input) ||
          !input.length ||
          input.length > 128 ||
          input.some((t) => typeof t !== 'string' || !t.trim())
        )
          throw new Error('嵌入请求必须提供非空文本。')
        const r = await privateJson(url, { model: p.model, input, encoding_format: 'float' }, key)
        if (r?.model && r.model !== p.model) throw new Error('服务返回的模型名与所选配置不一致。')
        if (!Array.isArray(r?.data) || r.data.length !== input.length)
          throw new Error('模型返回的向量数量与输入不一致。')
        const result = []
        for (const [i, row] of r.data.entries()) {
          const n = row?.index ?? i,
            v = row?.embedding
          if (!Number.isInteger(n) || n < 0 || n >= input.length || result[n] || !Array.isArray(v))
            throw new Error('服务返回了无效的向量索引。')
          if (v.length !== p.dimension)
            throw new Error(`期望 ${p.dimension} 维，服务实际返回 ${v.length} 维；请确认模型并新建匹配的索引。`)
          if (!v.every(Number.isFinite) || !v.some((x) => x !== 0)) throw new Error('服务返回了无效或全零的向量。')
          result[n] = v
        }
        return result
      },
    }
  }
  async function saveChat(params) {
    const s = await read()
    if (params?.useEngine === true) s.chatUseEngine = true
    else {
      const url = endpoint(params?.baseUrl, 'chat/completions')
      await privateTarget(url)
      if (typeof params.model !== 'string' || !params.model.trim() || params.model.length > 200)
        throw new Error('请输入生成模型名称。')
      const baseUrl = url.href.slice(0, -'/chat/completions'.length)
      s.chat = {
        baseUrl,
        model: params.model.trim(),
        encryptedKey: protect(params.apiKey, s.chat?.baseUrl === baseUrl ? s.chat.encryptedKey : ''),
      }
      delete s.chatUseEngine
    }
    await write(s)
  }
  async function chatProfile(state, client, call) {
    if (state.chat && state.chatUseEngine !== true)
      return { ...state.chat, source: 'workbench', key: reveal(state.chat) }
    let cfg
    try {
      cfg = await call(client, 'GetAIGlobalConfig', {})
    } catch {
      return null
    }
    let providers
    for (const m of [...(cfg.IntelligentModels || []), ...(cfg.LightweightModels || [])]) {
      let p = m.Provider
      if (!p?.BaseURL && !p?.Domain && !p?.Endpoint && m.ProviderId && m.ProviderId !== '0') {
        try {
          providers ||= (await call(client, 'ListAIProviders', {})).Providers || []
          p = providers.find((x) => String(x.Id) === String(m.ProviderId))?.Config
        } catch {
          continue
        }
      }
      if (!m.ModelName || !p || p.Disabled || p.Proxy) continue
      let raw = (p.EnableEndpoint && p.Endpoint) || p.BaseURL || p.Domain
      if (!raw) continue
      if (!/^https?:\/\//i.test(raw)) raw = (p.NoHttps ? 'http://' : 'https://') + raw
      try {
        const url = endpoint(raw, 'chat/completions')
        await privateTarget(url)
        return {
          source: 'engine',
          baseUrl: url.href.slice(0, -'/chat/completions'.length),
          model: m.ModelName,
          key: p.APIKey || '',
        }
      } catch {
        /* 非内网或无明确地址的服务不承载本批资料。 */
      }
    }
    return null
  }
  async function getChatSettings(client, call) {
    const state = await read()
    const p = await chatProfile(state, client, call)
    return {
      source: p?.source || 'none',
      baseUrl: p?.baseUrl || '',
      model: p?.model || '',
      hasKey: !!p?.key,
      ...(state.chatUseEngine === true ? { useEngine: true } : {}),
    }
  }
  async function openChat(client, call) {
    const p = await chatProfile(await read(), client, call)
    if (!p) throw new Error('未配置可用的内网生成模型。仍可查阅原文、执行工艺任务；完整语义萃取需配置生成模型。')
    return {
      model: p.model,
      baseUrl: p.baseUrl,
      chat: async (messages) => {
        try {
          const data = await privateJson(
            endpoint(p.baseUrl, 'chat/completions'),
            { model: p.model, messages, temperature: 0, stream: false },
            p.key,
            90000,
          )
          const answer = data?.choices?.[0]?.message?.content
          if (typeof answer !== 'string' || !answer.trim() || answer.length > 131072)
            throw new Error('生成服务未返回可用的文本。')
          return answer.trim()
        } catch (e) {
          throw Object.assign(new Error(e.message), { jobCode: 'chat_unavailable' })
        }
      },
    }
  }
  return {
    getSettings,
    setSettings: (params) => save(() => update(params)),
    openProvider,
    getChatSettings,
    setChatSettings: (params) => save(() => saveChat(params)),
    openChat,
    async probe() {
      const provider = await openProvider()
      const [v] = await provider.embed(['工控连接测试'])
      return { model: provider.model, dimension: v.length }
    },
  }
}
module.exports = { createEmbeddingService, endpoint, privateTarget, privateJson, ENGINE_PROFILE }
