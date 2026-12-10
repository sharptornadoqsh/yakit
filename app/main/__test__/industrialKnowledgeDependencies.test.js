// @vitest-environment node
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import dep from '../handlers/industrialKnowledgeDependencies'

const names = [
  'llama-server',
  'model-Qwen3-Embedding-0.6B-Q4',
  'page2image',
  'pandoc',
  'ffmpeg',
  'whisper.cpp',
  'model-whisper-medium-q5',
]
const model = 'Qwen3-Embedding-0.6B-Q4_K_M'
function stream(callback) {
  const result = new EventEmitter()
  result.cancel = vi.fn()
  queueMicrotask(() => {
    callback?.()
    result.emit('data', {})
    result.emit('end')
  })
  return result
}
function mock(initial = []) {
  const ready = new Set(initial)
  const client = {
    getChannel: () => ({ getTarget: () => 'dns:127.0.0.1:33333' }),
    InstallThirdPartyBinary: vi.fn(({ Name }) => stream(() => ready.add(Name))),
    StartLocalModel: vi.fn(() => stream()),
  }
  const rpc = vi.fn(async (_, name, p) => {
    if (name === 'ListThirdPartyBinary')
      return {
        Binaries: [...names, '其他引擎工具'].map((Name) => ({
          Name,
          SupportCurrentPlatform: Name !== 'pandoc',
          DownloadURL: 'do-not-expose',
          InstallPath: 'do-not-expose',
        })),
      }
    if (name === 'IsThirdPartyBinaryReady') return { IsReady: ready.has(p.Name) }
    if (name === 'GetSupportedLocalModels')
      return { Models: [{ Name: model, Type: 'embedding', FileName: model + '.gguf' }] }
    if (name === 'IsLocalModelReady') return { Ok: true }
    throw Error('未知调用')
  })
  return { client, rpc }
}
const offline = () => Promise.reject(Object.assign(new Error('拒绝连接'), { code: 'ECONNREFUSED' }))
describe('工控知识库依赖', () => {
  it('仅列出固定组件；状态实际重查，不导出引擎安装路径或下载链接', async () => {
    const { client, rpc } = mock(['ffmpeg']),
      tools = dep.createDependencyTools(rpc)
    const rows = await tools.list(client)
    expect(rows.map((r) => r.name).sort()).toEqual([...names].sort())
    expect(rows.find((r) => r.name === 'ffmpeg').status).toBe('ready')
    expect(rows.find((r) => r.name === 'pandoc').status).toBe('unsupported')
    expect(rows.find((r) => r.name === 'llama-server').status).toBe('missing')
    expect(JSON.stringify(rows)).not.toContain('do-not-expose')
    expect(client.InstallThirdPartyBinary).not.toHaveBeenCalled()
    expect(client.StartLocalModel).not.toHaveBeenCalled()
  })
  it('远程或来源不明的引擎一律不查、不装、不启动；不允许任意名字与参数', async () => {
    const { client, rpc } = mock(),
      requestJSON = vi.fn(),
      tools = dep.createDependencyTools(rpc, { requestJSON })
    for (const addr of ['dns:10.0.1.2:555', 'dns:localhost.bad:22', '']) {
      const remote = { ...client, getChannel: () => ({ getTarget: () => addr }) }
      await expect(tools.list(remote)).rejects.toThrow('本机引擎')
      await expect(tools.install(remote, 'ffmpeg')).rejects.toThrow('本机引擎')
      await expect(tools.startLocalEmbedding(remote)).rejects.toThrow('本机引擎')
    }
    for (const name of ['其他引擎工具', '../ffmpeg', { Name: 'ffmpeg', Force: true }])
      await expect(tools.install(client, name)).rejects.toThrow()
    expect(rpc).not.toHaveBeenCalled()
    expect(requestJSON).not.toHaveBeenCalled()
  })
  it('只对缺失且支持的组件启动固定非强制安装，结束后以引擎复核为准', async () => {
    const { client, rpc } = mock(['llama-server']),
      tools = dep.createDependencyTools(rpc)
    await tools.install(client, 'llama-server')
    await expect(tools.install(client, 'pandoc')).rejects.toThrow()
    expect(client.InstallThirdPartyBinary).not.toHaveBeenCalled()
    await expect(tools.install(client, 'ffmpeg')).resolves.toMatchObject({ name: 'ffmpeg', ready: true })
    expect(client.InstallThirdPartyBinary.mock.calls[0][0]).toEqual({ Name: 'ffmpeg', Force: false })
    client.InstallThirdPartyBinary.mockImplementation(() => stream())
    await expect(tools.install(client, 'whisper.cpp')).rejects.toThrow('未确认')
  })
  it('已有非匹配服务不占端口；模型已安装或端口有响应都不等同于成功', async () => {
    const { client, rpc } = mock(names)
    const tools = dep.createDependencyTools(rpc, { requestJSON: async () => ({ data: [{ id: 'another-service' }] }) })
    await expect(tools.startLocalEmbedding(client)).resolves.toMatchObject({ ready: false })
    const invalid = dep.createDependencyTools(rpc, {
      requestJSON: async (url) =>
        url === '/v1/models' ? { data: [{ id: model }] } : { data: [{ embedding: [0, NaN] }] },
    })
    await expect(invalid.startLocalEmbedding(client)).resolves.toMatchObject({ ready: false })
    expect(client.StartLocalModel).not.toHaveBeenCalled()
    const missing = mock([])
    expect(
      (await dep.createDependencyTools(missing.rpc, { requestJSON: offline }).startLocalEmbedding(missing.client))
        .notice,
    ).toContain('不会自动下载')
    expect(missing.client.StartLocalModel).not.toHaveBeenCalled()
  })
  it('动态核对官方模型后只以固定回环参数启动，必须取得非零有限向量才返回地址/维度', async () => {
    const { client, rpc } = mock(names)
    const requestJSON = vi
      .fn()
      .mockImplementationOnce(offline)
      .mockResolvedValueOnce({ data: [{ id: model }] })
      .mockResolvedValueOnce({ data: [{ embedding: [0.1, 0.2, 0.3] }] })
    const result = await dep.createDependencyTools(rpc, { requestJSON }).startLocalEmbedding(client)
    expect(client.StartLocalModel.mock.calls[0][0]).toEqual({
      ModelName: model,
      Host: '127.0.0.1',
      Port: 11435,
      Pooling: 'last',
      StartupTimeoutMs: 45000,
    })
    expect(result).toMatchObject({ ready: true, baseUrl: 'http://127.0.0.1:11435/v1', model, dimension: 3 })
    expect(requestJSON.mock.calls.at(-1)).toEqual(['/v1/embeddings', { model, input: '本机嵌入连通性核对' }])
    expect(client.InstallThirdPartyBinary).not.toHaveBeenCalled()
  })
})
