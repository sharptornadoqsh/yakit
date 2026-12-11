import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { createRoot } from 'react-dom/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mountModelSettings } from '../nativeModels/bootstrap'

// 表单、通知、弹窗和保存均使用原版组件。
vi.mock('@/components/configNetwork/modelDesktopExtras', () => import('../nativeModels/ModelResponsePreview'))
vi.mock('@/services/electronBridge', async () => vi.importActual('../../../services/electronBridge'))

describe('工控原生模型设置窗口', () => {
  const model = {
    ModelName: 'workshop-primary',
    ProviderId: '1',
    Provider: { Type: 'openai', BaseURL: 'https://service.example/v1' },
    ExtraParams: [],
  }
  let config: unknown = {
    IntelligentModels: [model],
    LightweightModels: [],
    VisionModels: [],
    RoutingPolicy: 'balance',
  }
  const invoke = vi.fn(async (method: string, params?: unknown) => {
    if (method === 'SetAIGlobalConfig') {
      config = params
      return {}
    }
    if (method === 'GetAIGlobalConfig') return config
    if (method === 'AIConfigHealthCheck') return { Success: true }
    if (method === 'ProbeModelVision') return { SupportsImageInput: false, SupportsImageToolCalling: false }
    if (method === 'QueryAIProvider') return { Providers: [], Total: 0 }
    if (method === 'GetAIThirdPartyAppConfigTemplate')
      return { Templates: [{ Name: 'openai', Verbose: 'OpenAI', Items: [] }] }
    if (method === 'ListAiModel') return { ModelName: ['workshop-primary'] }
    throw Error('意外的宿主调用：' + method)
  })
  let element: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  // 真实设置页首次装载包含动态导入；单独限时，不占用表单交互的断言时间。
  beforeAll(async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }))
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    const preferences = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => preferences.get(k) ?? null,
      setItem: (k: string, v: string) => preferences.set(k, v),
      removeItem: (k: string) => preferences.delete(k),
    })
    window.industrialModelHost = { invoke }
    element = document.body.appendChild(document.createElement('div'))
    root = createRoot(element)
    await act(async () => {
      await mountModelSettings(root)
    })
  }, 60_000)

  afterAll(async () => {
    try {
      await act(async () => root?.unmount())
    } finally {
      element?.remove()
      delete window.industrialModelHost
      vi.unstubAllGlobals()
    }
  })

  it('加载引擎主模型并通过原版第三方应用表单测试和保存，不需要通用桌面桥', async () => {
    expect(await screen.findByText('workshop-primary', {}, { timeout: 8000 })).toBeTruthy()
    expect(invoke).toHaveBeenCalledWith('GetAIGlobalConfig')
    const { default: i18n } = await import('@/i18n/i18n')
    // 两个测试入口加载不同语言资源；查询重试时按当前文案精确匹配。
    const label = (key: string) => (text: string) => text === i18n.t(key, { ns: ['yakitUi', 'aiAgent'] })
    fireEvent.click(await screen.findByRole('button', { name: label('YakitButton.add') }))
    expect(await screen.findByText(label('AIModelList.addThirdPartyApp'), {}, { timeout: 8000 })).toBeTruthy()
    await waitFor(() => expect(invoke.mock.calls.some(([m]) => m === 'GetAIThirdPartyAppConfigTemplate')).toBe(true))
    const field = (id: string) => document.querySelector<HTMLElement>('.ant-modal #' + id)!
    const input = (id: string, value: string) => fireEvent.change(field(id), { target: { value } })
    input('Type', 'openai')
    input('api_key', 'fixture-not-a-credential')
    input('model', 'industrial-ui-test')
    fireEvent.click(field('enable_endpoint'))
    input('endpoint', 'https://service.example/v1/chat/completions')
    fireEvent.click(await screen.findByRole('button', { name: label('AIModelList.testAndAddBtn') }))
    await waitFor(
      () =>
        expect(invoke).toHaveBeenCalledWith(
          'SetAIGlobalConfig',
          expect.objectContaining({
            IntelligentModels: expect.arrayContaining([
              expect.objectContaining({
                ModelName: 'industrial-ui-test',
                Provider: expect.objectContaining({
                  Type: 'openai',
                  Endpoint: 'https://service.example/v1/chat/completions',
                  EnableEndpoint: true,
                }),
              }),
            ]),
          }),
        ),
      { timeout: 5000 },
    )
    expect(invoke).toHaveBeenCalledWith(
      'AIConfigHealthCheck',
      expect.objectContaining({
        Config: expect.objectContaining({
          ExtraParams: expect.arrayContaining([{ Key: 'model', Value: 'industrial-ui-test' }]),
          Endpoint: 'https://service.example/v1/chat/completions',
        }),
      }),
    )
    expect(await screen.findByText('industrial-ui-test')).toBeTruthy()
    expect(window.require('fs')).toBeUndefined()
  }, 25_000)
})
