// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { runInNewContext } from 'node:vm'
import { createEmbeddingService, endpoint, privateTarget } from '../handlers/industrialEmbedding'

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
  await new Promise((ok) => server.close(ok))
  await fs.rm(dir, { force: true, recursive: true })
})

describe('工控内网模型配置', () => {
  it('引擎未连接也能读写、重开并实测两套独立配置，未配置服务不发送请求', async () => {
    const win = { webContents: { mainFrame: {} } },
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
    const initial = await invoke('chat-get')
    expect(initial.source).toBe('none')
    expect(initial.useEngine).not.toBe(true)
    expect(getClient).toHaveBeenCalledTimes(1)
    getClient.mockClear()
    await invoke('embedding-set', options())
    await invoke('chat-set', { model: 'chat-only', baseUrl: url })
    module.exports(win, getClient)
    expect((await invoke('embedding-get')).model).toBe('fixture')
    expect(await invoke('chat-get')).toMatchObject({ source: 'workbench', model: 'chat-only' })
    expect(calls).toHaveLength(0)
    expect(await invoke('embedding-test')).toEqual({ model: 'fixture', dimension: 2 })
    serve = (_body, res) => res.end(JSON.stringify({ choices: [{ message: { content: '就绪' } }] }))
    expect(await invoke('chat-test')).toEqual({ model: 'chat-only' })
    expect(calls.map(([route, body]) => [route, body.model])).toEqual([
      ['/v1/embeddings', 'fixture'],
      ['/v1/chat/completions', 'chat-only'],
    ])
    expect(getClient).not.toHaveBeenCalled()
    expect(() => handlers.get('industrial-model-chat-get')({ ...event, senderFrame: {} })).toThrow('工控主窗口')
    expect(() => handlers.get('industrial-knowledge-list')(event)).toThrow('Engine disconnected')
    expect(await invoke('chat-set', { useEngine: true })).toMatchObject({ source: 'none', useEngine: true })
    module.exports(win, getClient)
    expect(await invoke('chat-get')).toMatchObject({ source: 'none', useEngine: true, model: '', hasKey: false })
    await expect(invoke('chat-test')).rejects.toThrow('未配置')
    expect(calls).toHaveLength(2)
    expect((await invoke('embedding-get')).model).toBe('fixture')
    await invoke('chat-set', { baseUrl: url, model: 'chat-again' })
    module.exports(win, getClient)
    const restored = await invoke('chat-get')
    expect(restored).toMatchObject({ source: 'workbench', model: 'chat-again' })
    expect(restored.useEngine).not.toBe(true)
  })
  it('引擎管理的向量配置不冒充已独立测试的内网配置', async () => {
    await model.setSettings({ mode: 'engine' })
    await expect(model.probe()).rejects.toThrow('引擎管理')
    expect(calls).toHaveLength(0)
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
  it('拒绝公有地址、混合 DNS 及重定向，错误体不进入用户日志', async () => {
    await expect(model.setSettings(options({ baseUrl: 'https://8.8.8.8/v1' }))).rejects.toThrow('内网')
    const resolve = vi.fn(async () => [
      { address: '127.0.0.1', family: 4 },
      { address: '1.1.1.1', family: 4 },
    ])
    await expect(privateTarget(endpoint('http://sample.internal/v1', 'embeddings'), resolve)).rejects.toThrow('内网')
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
    const rpc = vi.fn(async () => ({
      IntelligentModels: [{ ModelName: 'public', Provider: { BaseURL: 'https://8.8.8.8/v1' } }],
    }))
    expect((await model.getChatSettings({}, rpc)).source).toBe('none')
    await model.setChatSettings({ baseUrl: url, model: '工控生成' })
    serve = (_b, r) => r.end(JSON.stringify({ choices: [{ message: { content: '测试回答' } }] }))
    expect(await (await model.openChat({}, rpc)).chat([{ role: 'user', content: '测试' }])).toBe('测试回答')
    expect(calls.at(-1)[0]).toBe('/v1/chat/completions')
    expect(calls.at(-1)[2]).toBeUndefined()
  })
})
