// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import https from 'node:https'
import dns from 'node:dns'
import { Readable, Writable } from 'node:stream'
import { runInNewContext } from 'node:vm'
import { createEmbeddingService, endpoint, modelTarget } from '../handlers/industrialEmbedding'

let dir, server, model, url, serve, calls
const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s).reverse(),
  decryptString: (b) => Buffer.from(b).reverse().toString(),
}
const options = (extra = {}) => ({
  mode: 'custom',
  model: 'fixture',
  baseUrl: url,
  dimension: 2,
  revision: 'r1',
  ...extra,
})
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'industrial-model-'))
  calls = []
  serve = (body, res) =>
    res.end(
      JSON.stringify({
        model: body.model,
        data: body.input.map((_, i) => ({ index: i, embedding: [i + 1, 2] })).reverse(),
      }),
    )
  server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const b of req) chunks.push(b)
    const body = JSON.parse(Buffer.concat(chunks))
    calls.push([req.url, body, req.headers.authorization])
    serve(body, res)
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  url = 'http://127.0.0.1:' + server.address().port + '/v1'
  model = createEmbeddingService({ directory: dir, safeStorage })
})
afterEach(async () => {
  vi.restoreAllMocks()
  await new Promise((ok) => server.close(ok))
  await fs.rm(dir, { force: true, recursive: true })
})

describe('工控内网模型配置', () => {
  it('引擎断开时仍可读写和测试嵌入，不再注册工控私有聊天配置', async () => {
    const resolveProxy = vi.fn(async () => 'PROXY localhost:7654')
    const win = { webContents: { mainFrame: {}, session: { resolveProxy } } },
      handlers = new Map(),
      event = { sender: win.webContents, senderFrame: win.webContents.mainFrame }
    const getClient = vi.fn(() => {
      throw new Error('Engine disconnected')
    })
    const file = path.resolve('app/main/handlers/industrialKnowledge.js'),
      load = createRequire(file),
      module = { exports: {} }
    const deps = {
      electron: { ipcMain: { handle: (k, fn) => handlers.set(k, fn) }, app: { getPath: () => dir }, safeStorage },
      '../desktopEdition': { isNewMemfit: () => true },
      '../security': { assertTrustedAppSender: vi.fn() },
    }
    runInNewContext(await fs.readFile(file, 'utf8'), { module, require: (id) => deps[id] || load(id) })
    module.exports(win, getClient)
    const invoke = (name, input) => handlers.get('industrial-model-' + name)(event, input)
    expect((await invoke('embedding-get')).mode).toBe('unconfigured')
    await invoke('embedding-set', options())
    module.exports(win, getClient)
    expect((await invoke('embedding-get')).model).toBe('fixture')
    expect(await invoke('embedding-test')).toEqual({ model: 'fixture', dimension: 2 })
    expect(getClient).not.toHaveBeenCalled()
    expect(handlers.has('industrial-model-chat-set')).toBe(false)
    expect(handlers.has('industrial-model-open')).toBe(true)
    expect(() => handlers.get('industrial-model-open')({ ...event, senderFrame: {} })).toThrow('工控主窗口')
    expect(() => handlers.get('industrial-knowledge-list')(event)).toThrow('Engine disconnected')
    expect(resolveProxy).not.toHaveBeenCalled()
    vi.spyOn(dns.promises, 'lookup').mockResolvedValue([{ address: '198.18.1.168', family: 4 }])
    await expect(invoke('embedding-set', options({ baseUrl: 'https://api.siliconflow.cn/v1' }))).resolves.toMatchObject(
      { mode: 'custom' },
    )
    expect(resolveProxy).toHaveBeenCalledWith('https://api.siliconflow.cn/v1/embeddings')
  })
  it('引擎管理的向量配置不冒充已独立测试的内网配置', async () => {
    await model.setSettings({ mode: 'engine' })
    await expect(model.probe()).rejects.toThrow('引擎管理')
    expect(calls).toHaveLength(0)
  })
  it('系统路由切换时保存和请求使用同一个模型绑定，向量可正常返回', async () => {
    const baseUrl = 'https://api.siliconflow.cn/v1'
    const lookup = vi.spyOn(dns.promises, 'lookup').mockResolvedValue([{ address: '1.1.1.1', family: 4 }])
    const resolveProxy = vi.fn().mockResolvedValue('DIRECT')
    const service = createEmbeddingService({ directory: dir, safeStorage, resolveProxy })
    const settings = options({ baseUrl, model: 'Qwen/Qwen3-VL-Embedding-8B', dimension: 4096 })
    const direct = await service.setSettings(settings)
    const post = vi.spyOn(https, 'request').mockImplementation(
      (_opts, receive) =>
        new Writable({
          write(chunk, _encoding, done) {
            const body = JSON.parse(chunk)
            const response = Readable.from([
              Buffer.from(
                JSON.stringify({
                  model: body.model,
                  data: body.input.map((_, index) => ({ index, embedding: Array(4096).fill(0.5) })),
                }),
              ),
            ])
            response.statusCode = 200
            receive(response)
            done()
          },
        }),
    )
    lookup.mockResolvedValue([{ address: '198.18.1.168', family: 4 }])
    resolveProxy.mockResolvedValue('PROXY 127.0.0.1:7897; DIRECT')
    const proxied = await service.setSettings(settings)
    expect(proxied.profileId).toBe(direct.profileId)
    expect(post).not.toHaveBeenCalled()
    await expect(service.probe()).resolves.toEqual({ model: settings.model, dimension: 4096 })
    expect(post.mock.calls[0][0]).toMatchObject({
      hostname: 'api.siliconflow.cn',
      path: '/v1/embeddings',
      method: 'POST',
      agent: { proxy: { hostname: '127.0.0.1' } },
      rejectUnauthorized: true,
    })
    resolveProxy.mockResolvedValue('DIRECT')
    await expect(service.probe()).rejects.toThrow('保留')
    expect(post).toHaveBeenCalledTimes(1)
    lookup.mockResolvedValue([{ address: '1.1.1.1', family: 4 }])
    const previous = await service.openProvider(proxied.profileId)
    const vectors = await previous.embed(['甲', '乙'])
    expect(vectors.map((v) => v.length)).toEqual([4096, 4096])
    expect(post.mock.calls[1][0].agent).toBe(false)
    expect(resolveProxy).toHaveBeenCalledWith(baseUrl + '/embeddings')
  })
  it('本机代理收到的是目标域名的 CONNECT；代理拒绝时不发送密钥或文本，也不降级直连', async () => {
    vi.spyOn(dns.promises, 'lookup').mockResolvedValue([{ address: '198.18.1.168', family: 4 }])
    const resolveProxy = async () => 'PROXY 127.0.0.1:' + server.address().port + '; DIRECT'
    const service = createEmbeddingService({ directory: dir, safeStorage, resolveProxy })
    const exchanges = []
    server.on('connect', (req, socket, head) => {
      exchanges.push([req.url, req.headers.authorization, req.headers['proxy-authorization'], head.length])
      socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
    })
    await service.setSettings(options({ baseUrl: 'https://api.siliconflow.cn/v1', apiKey: 'fixture-only' }))
    await expect(service.probe()).rejects.toThrow('连接')
    expect(exchanges).toEqual([['api.siliconflow.cn:443', undefined, undefined, 0]])
    expect(calls).toHaveLength(0)
  })
  it('仅标准 HTTPS 端点可选本机 HTTP 代理，直接路由和混合解析不接纳虚拟地址', async () => {
    const target = endpoint('https://api.siliconflow.cn/v1', 'embeddings')
    const fake = { address: '198.18.1.168', family: 4 }
    const lookup = async () => [fake]
    const route = vi.fn(async () => 'PROXY 127.0.0.1:7897')
    for (const base of [
      'https://other.example/v1',
      'https://api.siliconflow.cn:444/v1',
      'http://api.siliconflow.cn/v1',
      'https://api.siliconflow.cn/v1/chat/completions',
    ])
      await expect(modelTarget(endpoint(base, 'embeddings'), lookup, route)).rejects.toThrow('保留')
    await expect(modelTarget(target, async () => [fake, { address: '1.1.1.1', family: 4 }], route)).rejects.toThrow(
      '混合',
    )
    expect(route).not.toHaveBeenCalled()
    await expect(modelTarget(target, lookup, async () => 'PROXY [::1]:7654')).resolves.toEqual({
      network: 'https',
      proxy: { protocol: 'http:', hostname: '::1', port: 7654 },
    })
    await expect(modelTarget(target, lookup, async () => 'DIRECT; PROXY 127.0.0.1:7897')).rejects.toThrow('保留')
    for (const rules of ['PROXY remote.example:7897', 'PROXY 127.0.0.1:65536', 'SOCKS5 localhost:1080']) {
      await expect(modelTarget(target, lookup, async () => rules)).rejects.toThrow('系统代理')
    }
    await expect(
      modelTarget(target, lookup, async () => {
        throw Error()
      }),
    ).rejects.toThrow('系统代理')
  })
  it('未选服务不会放行，保存不发送资料；回环测试检查实际维度和返回索引', async () => {
    expect((await model.getSettings()).mode).toBe('unconfigured')
    await expect(model.probe()).rejects.toThrow('匹配')
    const cfg = await model.setSettings(options({ baseUrl: url + '/embeddings', apiKey: 'fixture-only-key' }))
    expect(calls).toHaveLength(0)
    expect(cfg).toMatchObject({ baseUrl: url, model: 'fixture', hasKey: true })
    expect(JSON.stringify(cfg)).not.toContain('fixture-only-key')
    expect(await fs.readFile(path.join(dir, 'embedding-profiles-v1.json'), 'utf8')).not.toContain('fixture-only-key')
    await expect(model.probe()).resolves.toEqual({ dimension: 2, model: 'fixture' })
    expect(calls[0]).toEqual([
      '/v1/embeddings',
      { input: ['工控连接测试'], model: 'fixture', encoding_format: 'float' },
      'Bearer fixture-only-key',
    ])
    expect(await (await model.openProvider()).embed(['甲', '乙'])).toEqual([
      [1, 2],
      [2, 2],
    ])
  })
  it('换模型不沿用密钥，重开后旧库仍绑定原模型而非新默认配置', async () => {
    const old = await model.setSettings(options({ apiKey: 'once' }))
    const next = await model.setSettings(options({ model: '另一个', dimension: 3 }))
    expect(old.profileId).not.toBe(next.profileId)
    expect(next.hasKey).toBe(false)
    model = createEmbeddingService({ directory: dir, safeStorage })
    expect((await model.openProvider(old.profileId)).model).toBe('fixture')
    await expect((await model.openProvider()).embed(['甲'])).rejects.toThrow('实际返回 2 维')
    await model.setSettings(options({ apiKey: null }))
    expect((await model.getSettings()).hasKey).toBe(false)
  })
  it('统一地址入口保留 TLS、混合 DNS 与重定向检查', async () => {
    await expect(model.setSettings(options({ baseUrl: 'https://8.8.8.8/v1' }))).resolves.toMatchObject({
      mode: 'custom',
    })
    await expect(model.setSettings(options({ baseUrl: 'http://8.8.8.8/v1' }))).rejects.toThrow('HTTPS')
    await expect(model.setSettings(options({ baseUrl: 'http://169.254.169.254/v1' }))).rejects.toThrow('保留')
    expect(calls).toHaveLength(0)
    const resolve = vi.fn(async () => [
      { address: '127.0.0.1', family: 4 },
      { address: '1.1.1.1', family: 4 },
    ])
    await expect(modelTarget(endpoint('http://sample.internal/v1', 'embeddings'), resolve)).rejects.toThrow('混合')
    await model.setSettings(options())
    serve = (_b, r) => {
      r.writeHead(302, { Location: 'https://example.org/test' })
      r.end()
    }
    await expect(model.probe()).rejects.toThrow('重定向')
    serve = (_b, r) => {
      r.writeHead(401)
      r.end('fixture-secret-body')
    }
    await expect(model.probe()).rejects.toThrow('HTTP 401')
    expect(calls).toHaveLength(2)
  })
  it('拒绝错误模型、维度、缺失/重复向量与全零结果', async () => {
    await model.setSettings(options())
    for (const result of [
      { model: 'wrong', data: [] },
      { data: [{ embedding: [1] }] },
      { data: [] },
      { data: [{ embedding: [0, 0] }] },
    ]) {
      serve = (_b, r) => r.end(JSON.stringify(result))
      await expect(model.probe()).rejects.toThrow()
    }
    serve = (_b, r) =>
      r.end(
        JSON.stringify({
          data: [
            { index: 0, embedding: [1, 2] },
            { index: 0, embedding: [2, 3] },
          ],
        }),
      )
    await expect((await model.openProvider()).embed(['一', '二'])).rejects.toThrow('索引')
  })
  it('系统密钥链不可用时不保存明文；聊天模型与向量模型互不代用', async () => {
    const none = createEmbeddingService({ directory: dir, safeStorage: { isEncryptionAvailable: () => false } })
    await expect(none.setSettings(options({ apiKey: 'not-stored' }))).rejects.toThrow('密钥')
    await model.setSettings(options({ apiKey: 'embed-only' }))
    expect(model.openChat).toBeUndefined()
    expect(calls).toHaveLength(0)
  })
})
