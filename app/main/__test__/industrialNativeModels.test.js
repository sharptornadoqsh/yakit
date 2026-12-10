// @vitest-environment node
import { EventEmitter } from 'node:events'
import { describe, it, expect, vi } from 'vitest'
import { registerModelWindow, invokeModel } from '../handlers/industrialNativeModels'
import { openNativeChat } from '../handlers/industrialNativeChat'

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
    const rpc = vi.fn(async () => ({ IntelligentModels: [{ ModelName: '已保存模型' }] }))
    const open = registerModelWindow(
      parent,
      { BrowserWindow: Window, ipcMain: { handle: (name, fn) => methods.set(name, fn) } },
      () => ({}),
      rpc,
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
  })
  it('固定模型请求保留端点与 API 类型，不按域名另建配置；其他操作不转交引擎', async () => {
    const rpc = vi.fn(async () => ({}))
    const input = {
      IntelligentModels: [
        {
          ModelName: 'test',
          Provider: { Type: 'openai', APIType: 'responses', Endpoint: 'https://service.example/v1' },
        },
      ],
    }
    await invokeModel(rpc, {}, 'SetAIGlobalConfig', input)
    expect(rpc.mock.calls[0].slice(1, 3)).toEqual(['SetAIGlobalConfig', input])
    await expect(
      invokeModel(rpc, {}, 'ListAiModel', { Config: JSON.stringify({ Type: 'yak-script' }) }),
    ).rejects.toThrow('不执行脚本')
    expect(rpc).toHaveBeenCalledOnce()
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
    expect(Code).toContain('ai.IntelligentChat(')
    expect(Code).not.toContain('TQ-19')
    expect(JSON.parse(ExecParams[0].Value)).toEqual(rows)
    stream.emit('end')
    await expect(response).rejects.toThrow('未返回有效回答')
  })
})
