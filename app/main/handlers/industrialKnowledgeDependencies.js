const http = require('node:http')

const entries = [
  ['llama-server', '本机模型运行器', 'embedding'],
  ['model-Qwen3-Embedding-0.6B-Q4', '本机 Qwen3 嵌入权重', 'embedding'],
  ['page2image', '页面渲染工具', 'document'],
  ['pandoc', '文档格式转换', 'document'],
  ['ffmpeg', '音视频解码', 'media'],
  ['whisper.cpp', '本机语音识别运行器', 'media'],
  ['model-whisper-medium-q5', '本机语音识别权重', 'media'],
]
const MODEL = 'Qwen3-Embedding-0.6B-Q4_K_M',
  PORT = 11435,
  BASE = 'http://127.0.0.1:' + PORT + '/v1'
const allowedModelIds = new Set([MODEL, MODEL + '.gguf'])

function assertLocal(client) {
  const target = client?.getChannel?.()?.getTarget?.()
  if (
    typeof target !== 'string' ||
    !/^(?:unix(?:-abstract)?:.+|(?:dns:\/{0,3}|ipv[46]:)?(?:localhost|127\.0\.0\.1|\[::1\]):\d+)$/i.test(target)
  ) {
    throw new Error('依赖检查、安装和启动只允许当前本机引擎。')
  }
}
function fixedStream(client, method, params, limit) {
  return new Promise((resolve, reject) => {
    let call
    try {
      call = client[method](params, { deadline: Date.now() + limit })
    } catch {
      return reject(new Error('本机引擎不支持所需操作。'))
    }
    const timer = setTimeout(() => {
      reject(new Error('等待引擎操作超时，请刷新实际状态。'))
      call.cancel?.()
    }, limit)
    call.on('data', () => {})
    call.once('error', () => {
      clearTimeout(timer)
      reject(new Error('本机引擎操作失败，请检查安装源、运行环境与引擎日志。'))
    })
    call.once('end', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

// 只访问固定回环地址，不跟随跳转、不读取系统代理、不携带密钥或用户文档。
function localHttp(endpoint, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null
    const request = http.request(
      {
        hostname: '127.0.0.1',
        port: PORT,
        path: endpoint,
        method: data ? 'POST' : 'GET',
        agent: false,
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume()
          return reject(new Error('本机服务未返回成功状态。'))
        }
        const chunks = []
        let size = 0
        res.on('data', (chunk) => {
          size += chunk.length
          if (size > 512 * 1024) {
            request.destroy(new Error('本机响应过大。'))
            return
          }
          chunks.push(chunk)
        })
        res.on('error', reject)
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } catch {
            reject(new Error('本机响应不是有效 JSON。'))
          }
        })
      },
    )
    const timeout = setTimeout(() => request.destroy(new Error('本机嵌入实测超时。')), 6000)
    request.once('close', () => clearTimeout(timeout)).once('error', reject)
    request.end(data)
  })
}
const notReady = (notice) => ({ ready: false, baseUrl: BASE, model: '', dimension: 0, notice })
async function probe(requestJSON) {
  let info
  try {
    info = await requestJSON('/v1/models')
  } catch (e) {
    return e?.code === 'ECONNREFUSED'
      ? null
      : notReady('该端口已有响应或暂时不可验证；未启动另一个进程。请核对本机服务。')
  }
  const model = info?.data?.find?.((item) => allowedModelIds.has(item?.id))?.id
  if (!model) return notReady('本机 11435 端口未列出固定 Qwen3 嵌入模型；未覆盖已有服务。')
  try {
    const result = await requestJSON('/v1/embeddings', { model, input: '本机嵌入连通性核对' })
    const vector = result?.data?.[0]?.embedding
    if (result?.model && !allowedModelIds.has(result.model))
      return notReady('嵌入响应的模型标识与预期不一致，未标记为可用。')
    if (
      !Array.isArray(vector) ||
      !vector.length ||
      vector.length > 65536 ||
      !vector.every(Number.isFinite) ||
      !vector.some((v) => v !== 0)
    ) {
      return notReady('本机端点没有返回有效向量，请确认服务确为嵌入模式。')
    }
    return {
      ready: true,
      baseUrl: BASE,
      model,
      dimension: vector.length,
      notice: '已用非业务短句取得本机向量。请到嵌入设置填写下列地址、模型和维度，再测试并保存。',
    }
  } catch {
    return notReady('端口已响应，但未能完成真实嵌入请求；未标记为可用。')
  }
}

function createDependencyTools(rpc, { requestJSON = localHttp } = {}) {
  const installing = new WeakMap()
  async function list(client) {
    assertLocal(client)
    const response = await rpc(client, 'ListThirdPartyBinary', {})
    if (!Array.isArray(response?.Binaries)) throw new Error('引擎未返回依赖清单。')
    return Promise.all(
      entries.map(async ([name, label, group]) => {
        const found = response.Binaries.find((item) => item.Name === name),
          supported = found?.SupportCurrentPlatform === true
        if (!supported) return { name, label, group, supported: false, ready: false, status: 'unsupported' }
        try {
          const result = await rpc(client, 'IsThirdPartyBinaryReady', { Name: name })
          if (typeof result?.IsReady !== 'boolean') throw new Error()
          return { name, label, group, supported, ready: result.IsReady, status: result.IsReady ? 'ready' : 'missing' }
        } catch {
          return { name, label, group, supported, ready: false, status: 'unknown' }
        }
      }),
    )
  }
  async function install(client, name) {
    assertLocal(client)
    if (!entries.some(([id]) => id === name)) throw new Error('该项目不属于知识库依赖。')
    let active = installing.get(client)
    if (!active) {
      active = new Set()
      installing.set(client, active)
    }
    if (active.has(name)) throw new Error('此项目正在安装，请等待并刷新。')
    active.add(name)
    try {
      const item = (await list(client)).find((dep) => dep.name === name)
      if (item.ready) return item
      if (!item.supported || item.status === 'unknown') throw new Error('引擎未确认平台支持或就绪状态，未开始安装。')
      await fixedStream(client, 'InstallThirdPartyBinary', { Name: name, Force: false }, 20 * 60 * 1000)
      const final = (await list(client)).find((dep) => dep.name === name)
      if (!final?.ready) throw new Error('安装流程已结束，但引擎仍未确认依赖就绪。')
      return final
    } finally {
      active.delete(name)
    }
  }
  const starting = new WeakSet()
  async function startLocalEmbedding(client) {
    assertLocal(client)
    if (starting.has(client)) throw new Error('正在核对本机模型，请稍候。')
    starting.add(client)
    try {
      const live = await probe(requestJSON)
      if (live) return live
      const dependencies = (await list(client)).filter((x) => x.group === 'embedding')
      if (!dependencies.every((x) => x.ready))
        return notReady('请先核对本机运行器和 Qwen3 权重，两项就绪后再启动。不会自动下载。')
      let supported
      try {
        supported = await rpc(client, 'GetSupportedLocalModels', {})
      } catch {
        return notReady('未能取得本机引擎的模型清单；请核对引擎状态，或在本机模型管理中手动启动 Qwen3 嵌入服务。')
      }
      if (
        !supported?.Models?.some((x) => x.Name === MODEL && x.Type === 'embedding' && x.FileName === MODEL + '.gguf')
      ) {
        return notReady('引擎未声明匹配的官方模型标识，请在本机模型管理中核对；未猜测启动参数。')
      }
      const ready = await rpc(client, 'IsLocalModelReady', { ModelName: MODEL })
      if (ready?.Ok !== true) return notReady('模型注册存在，但引擎未确认权重可用。')
      await fixedStream(
        client,
        'StartLocalModel',
        { ModelName: MODEL, Host: '127.0.0.1', Port: PORT, Pooling: 'last', StartupTimeoutMs: 45000 },
        65000,
      )
      return (
        (await probe(requestJSON)) || notReady('启动调用已结束，11435 仍未响应；请稍后再验证，不会自动更改嵌入设置。')
      )
    } finally {
      starting.delete(client)
    }
  }
  return { list, install, startLocalEmbedding }
}
module.exports = { createDependencyTools }
