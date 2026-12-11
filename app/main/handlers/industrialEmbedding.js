const http = require('node:http')
const https = require('node:https')
const dns = require('node:dns').promises
const net = require('node:net')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { HttpsProxyAgent } = require('hpagent')

const ENGINE_PROFILE = createHash('sha256').update('industrial:engine-managed:v1').digest('hex')
const SILICONFLOW_EMBEDDINGS = 'https://api.siliconflow.cn/v1/embeddings'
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
    throw new Error('请输入完整的 HTTP(S) 服务地址。')
  }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) {
    throw new Error('模型地址仅接受 HTTP(S)，不得内含凭据、查询参数或片段。')
  }
  let base = u.pathname.replace(/\/+$/, '')
  if (base.endsWith('/' + operation)) base = base.slice(0, -operation.length - 1)
  u.pathname = (base || '/v1') + '/' + operation
  return u
}

function serviceNetwork(ip) {
  if (privateAddress(ip)) return 'lan'
  if (net.isIP(ip) === 6) return /^[23]/.test(ip) && !/^2001:db8:/i.test(ip) ? 'https' : ''
  if (net.isIP(ip) !== 4) return ''
  const [a, b] = ip.split('.').map(Number)
  return a > 0 &&
    a < 224 &&
    !(a === 169 && b === 254) &&
    !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 198 && (b === 18 || b === 19))
    ? 'https'
    : ''
}
async function resolveWithin(action, message) {
  let timer
  try {
    return await Promise.race([
      action(),
      new Promise((_, fail) => {
        timer = setTimeout(fail, 5000)
      }),
    ])
  } catch {
    throw new Error(message)
  } finally {
    clearTimeout(timer)
  }
}

function localSystemProxy(rules) {
  const first = String(rules).split(';', 1)[0].trim()
  if (first === 'DIRECT') return null
  const local = /^PROXY\s+(127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{0,4})$/i.exec(first)
  if (!local || Number(local[2]) > 65535) {
    throw new Error('嵌入服务的系统代理须为本机 HTTP 代理，请核对代理类型和端口。')
  }
  return { protocol: 'http:', hostname: local[1] === '[::1]' ? '::1' : '127.0.0.1', port: Number(local[2]) }
}

async function modelTarget(u, lookup = dns.lookup, resolveProxy) {
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const rows = net.isIP(host)
    ? [{ address: host, family: net.isIP(host) }]
    : await resolveWithin(() => lookup(host, { all: true }), '模型服务域名解析失败或超时。')
  const network = rows?.length && serviceNetwork(rows[0].address)
  const uniform = network && rows.every((r) => serviceNetwork(r.address) === network)
  if (resolveProxy && u.href === SILICONFLOW_EMBEDDINGS) {
    const virtual = rows?.length && rows.every(({ address }) => net.isIPv4(address) && /^198\.(18|19)\./.test(address))
    if (virtual || (uniform && network === 'https')) {
      const rules = await resolveWithin(
        () => resolveProxy(u.href),
        '读取系统代理失败或超时，请检查 Clash 的系统代理设置。',
      )
      // 系统决定首选路径；隧道只接收固定的 HTTPS 目标域名，虚拟 IP 不用于拨号。
      const proxy = localSystemProxy(rules)
      if (proxy) return { network: 'https', proxy }
      if (virtual) {
        throw new Error('嵌入服务解析到保留的虚拟地址，但系统选择了直连。请开启 Clash 系统代理或使用真实 DNS。')
      }
    }
  }
  if (!uniform) throw new Error('嵌入服务解析到保留地址或混合网络，请核对服务地址。')
  if (network === 'https' && u.protocol !== 'https:') throw new Error('远程嵌入服务请使用 HTTPS。')
  return { ...(rows.find((r) => r.family === 4) || rows[0]), network }
}

/** 每次发送前重新选择路由；只有直连使用校验过的 IP，代理隧道内仍验证服务证书。 */
async function embeddingJson(url, payload, key, network, resolveProxy) {
  const target = await modelTarget(url, dns.lookup, resolveProxy)
  if (target.network !== network) throw new Error('嵌入服务的网络位置已变化，请重新核对配置和索引绑定。')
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
        ...(target.proxy
          ? {
              agent: new HttpsProxyAgent({ proxy: target.proxy, timeout: 30000, keepAlive: false }),
              servername: url.hostname,
              rejectUnauthorized: true,
            }
          : {
              agent: false,
              autoSelectFamily: false,
              lookup: (_name, options, cb) => (options.all ? cb(null, [target]) : cb(null, target.address, target.family)),
            }),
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
    const timer = setTimeout(() => req.destroy(new Error('模型服务连接或响应超时。')), 30000)
    req.on('close', () => clearTimeout(timer))
    req.on('error', (err) =>
      reject(
        new Error(
          ['模型服务连接或响应超时。', '模型响应过大。'].includes(err.message)
            ? err.message
            : target.proxy
            ? '通过本机系统代理连接嵌入服务失败，请检查代理连接和 TLS 证书。'
            : '连接模型服务失败，请检查地址、端口或 TLS 证书。',
        ),
      ),
    )
    req.end(bytes)
  })
}

function profileId(p) {
  return createHash('sha256')
    .update(JSON.stringify([p.baseUrl, p.model, p.revision, p.dimension, ...(p.network === 'https' ? ['https'] : [])]))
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

function createEmbeddingService({ directory, safeStorage, resolveProxy }) {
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
      if (params?.mode !== 'custom') throw new Error('请选择引擎默认或自定义嵌入服务。')
      const u = endpoint(params.baseUrl, 'embeddings')
      const { network } = await modelTarget(u, dns.lookup, resolveProxy)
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
        network,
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
    if (id === ENGINE_PROFILE) throw new Error('向量服务由引擎管理；工作台只支持独立测试自定义嵌入服务。')
    const p = s.profiles[id]
    if (!p || profileId(p) !== id) throw new Error('未找到与该库匹配的 Embedding 配置，请在模型与连接中设置。')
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
        const r = await embeddingJson(
          url,
          { model: p.model, input, encoding_format: 'float' },
          key,
          p.network || 'lan',
          resolveProxy,
        )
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
  return {
    getSettings,
    setSettings: (params) => save(() => update(params)),
    openProvider,
    async probe() {
      const provider = await openProvider()
      const [v] = await provider.embed(['工控连接测试'])
      return { model: provider.model, dimension: v.length }
    },
  }
}
module.exports = { createEmbeddingService, endpoint, modelTarget, ENGINE_PROFILE }
