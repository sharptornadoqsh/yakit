// @vitest-environment node
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { describe, it, expect, vi } from 'vitest'
import { registerModelWindow, invokeModel } from '../handlers/industrialNativeModels'
import { openExtractionChat, openNativeChat } from '../handlers/industrialNativeChat'

describe('工控原生模型设置', () => {
  it('同一设置窗重复打开不新建；只接受该窗口主框架的模型操作', async () => {
    let panel
    const parent = { webContents: { getURL: () => 'file:///app/index.html' } }
    const methods = new Map()
    class Window extends EventEmitter {
      constructor(options) {
        super()
        this.options = options
        this.webContents = new EventEmitter()
        this.webContents.setWindowOpenHandler = vi.fn()
        panel = this
      }
      loadURL = vi.fn(async (url) => {
        this.webContents.mainFrame = { url }
      })
      show = vi.fn()
      focus = vi.fn()
      isDestroyed = () => false
      isMinimized = () => false
    }
    const rpc = vi.fn((_params, done) => done(null, { IntelligentModels: [{ ModelName: '已保存模型' }] }))
    const open = registerModelWindow(
      parent,
      { BrowserWindow: Window, ipcMain: { handle: (name, fn) => methods.set(name, fn) } },
      () => ({ GetAIGlobalConfig: rpc }),
      vi.fn(),
    )
    await open()
    await open()
    expect(panel.loadURL).toHaveBeenCalledOnce()
    expect(panel.focus).toHaveBeenCalledOnce()
    expect(panel.options.webPreferences).toMatchObject({
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
    })
    const invoke = methods.get('industrial-native-model-request')
    const event = { sender: panel.webContents, senderFrame: panel.webContents.mainFrame }
    await expect(invoke(event, 'GetAIGlobalConfig')).resolves.toMatchObject({
      IntelligentModels: [{ ModelName: '已保存模型' }],
    })
    expect(() => invoke({ ...event, sender: parent.webContents }, 'GetAIGlobalConfig')).toThrow('设置窗口')
    expect(() => invoke({ ...event, senderFrame: { ...event.senderFrame } }, 'GetAIGlobalConfig')).toThrow('设置窗口')
    await expect(invoke(event, 'UnknownMethod')).rejects.toThrow('不属于模型设置')
    expect(rpc).toHaveBeenCalledOnce()
    expect(rpc.mock.calls[0]).toEqual([{}, expect.any(Function)])
  })
  it('固定模型请求保留端点与 API 类型，不按域名另建配置；其他操作不转交引擎', async () => {
    const rpc = vi.fn((_params, done) => done(null, {}))
    const client = { SetAIGlobalConfig: rpc, ListAiModel: vi.fn(), ListAIProviders: vi.fn() }
    const input = {
      IntelligentModels: [
        {
          ModelName: 'test',
          Provider: { Type: 'openai', APIType: 'responses', Endpoint: 'https://service.example/v1' },
        },
      ],
    }
    await invokeModel(client, 'SetAIGlobalConfig', input)
    expect(rpc.mock.calls[0]).toEqual([input, expect.any(Function)])
    await expect(
      invokeModel(client, 'ListAiModel', { Config: JSON.stringify({ Type: 'yak-script' }) }),
    ).rejects.toThrow('不执行脚本')
    expect(rpc).toHaveBeenCalledOnce()
    await expect(invokeModel(client, 'ListAIProviders')).rejects.toThrow('不属于模型设置')
    expect(client.ListAIProviders).not.toHaveBeenCalled()
    expect(client.ListAiModel).not.toHaveBeenCalled()
  })
  it.each(['', 'http://127.0.0.1:17897'])(
    '原版和工控的八个设置操作原样使用代理字段 %s，不给慢请求另设时限',
    async (proxy) => {
      const channels = new Map()
      const file = path.resolve('app/main/handlers/configNetwork.js')
      const load = createRequire(file)
      const module = { exports: {} }
      const ipcMain = { handle: (name, fn) => channels.set(name, fn) }
      runInNewContext(fs.readFileSync(file, 'utf8'), {
        module,
        require: (id) => (id === 'electron' ? { ipcMain } : load(id)),
      })
      const names = [
        'GetAIGlobalConfig',
        'SetAIGlobalConfig',
        'ListAiModel',
        'AIConfigHealthCheck',
        'ProbeModelVision',
        'ProbeReasoningEffort',
        'QueryAIProvider',
        'GetAIThirdPartyAppConfigTemplate',
      ]
      const reply = { Success: true, Templates: [] }
      const client = Object.fromEntries(
        names.map((name) => [
          name,
          vi.fn((_p, callback) => {
            setTimeout(() => callback(null, reply), 125_000)
          }),
        ]),
      )
      module.exports({}, () => client)
      vi.useFakeTimers()
      try {
        for (const name of names) {
          const provider = {
            Type: 'openai',
            APIType: 'chat_completions',
            EnableEndpoint: true,
            Endpoint: 'https://service.example/v1/chat/completions',
            APIKey: 'fixture-only',
            Proxy: proxy,
          }
          const input = name === 'ListAiModel' ? { Config: JSON.stringify(provider) } : { Config: provider }
          const ordinary = channels.get(name)({}, input)
          const industrial = invokeModel(client, name, input)
          await vi.advanceTimersByTimeAsync(125_000)
          await expect(ordinary).resolves.toEqual(reply)
          await expect(industrial).resolves.toEqual(reply)
          for (const args of client[name].mock.calls) {
            expect(args).toHaveLength(2)
            expect(args[0]).toBe(input)
            expect(typeof args[1]).toBe('function')
          }
        }
      } finally {
        vi.useRealTimers()
      }
    },
  )
  it('引擎健康检查失败仍然失败，不自动保存配置或转到嵌入服务', async () => {
    const client = {
      AIConfigHealthCheck: (_p, cb) => cb(null, { Success: false, ResponseStatusCode: 401 }),
      SetAIGlobalConfig: vi.fn(),
    }
    await expect(invokeModel(client, 'AIConfigHealthCheck', {})).resolves.toEqual({
      Success: false,
      ResponseStatusCode: 401,
    })
    expect(client.SetAIGlobalConfig).not.toHaveBeenCalled()
  })
  it('未配置模型不生成，业务数据与固定的引擎调用保持分离', async () => {
    await expect(openNativeChat({}, async () => ({}))).rejects.toThrow('没有可用')
    const stream = new EventEmitter()
    const fake = { DebugPlugin: vi.fn(() => stream) }
    const cfg = { IntelligentModels: [{ ModelName: '主模型', Provider: { Type: 'openai' } }] }
    const gen = await openNativeChat(fake, async () => cfg)
    const rows = [{ role: 'user', content: '图号 TQ-19 的试件' }]
    const response = gen.chat(rows)
    await vi.waitFor(() => expect(fake.DebugPlugin).toHaveBeenCalledOnce())
    const [{ Code, ExecParams }] = fake.DebugPlugin.mock.calls[0]
    expect(fake.DebugPlugin.mock.calls[0]).toHaveLength(1)
    expect(Code).toContain('ai.IntelligentChat(')
    expect(Code).not.toContain('ai.timeout(')
    expect(Code).not.toContain('TQ-19')
    expect(JSON.parse(ExecParams[0].Value)).toEqual(rows)
    stream.emit('end')
    await expect(response).rejects.toThrow('未返回有效回答')
  })
  it.each([
    ['timeout', 'chat_timeout'],
    ['auth', 'chat_auth'],
    ['stream', 'chat_stream_interrupted'],
    ['limited', 'chat_rate_limited'],
    ['provider_denied', 'chat_provider_denied'],
    ['grpc-deadline', 'chat_timeout'],
    ['unavailable', 'chat_unavailable'],
  ])('萃取的原生聊天错误 %s 只返回固定的聊天分类', async (reason, jobCode) => {
    const stream = new EventEmitter()
    const client = {
      DebugPlugin: vi.fn(() => stream),
      GetAIGlobalConfig: (_params, done) =>
        done(null, { IntelligentModels: [{ ModelName: '合成主模型', Provider: { Type: 'openai' } }] }),
    }
    const gen = await openExtractionChat(client)
    const result = gen.chat([{ role: 'user', content: '合成测试' }])
    await vi.waitFor(() => expect(client.DebugPlugin).toHaveBeenCalledOnce())
    expect(client.DebugPlugin.mock.calls[0][0].Code).toContain('withMessages, ai.timeout(360)')
    if (reason === 'grpc-deadline') stream.emit('error', Object.assign(new Error('fixture-private'), { code: 4 }))
    else {
      stream.emit('data', {
        IsMessage: true,
        Message: Buffer.from(
          JSON.stringify({
            type: 'log',
            content: { level: 'info', data: 'INDUSTRIAL_CHAT_FAILURE:' + reason },
          }),
        ),
      })
      stream.emit('end')
    }
    await expect(result).rejects.toMatchObject({ jobCode })
    await expect(result).rejects.not.toThrow('fixture-private')
  })
})
