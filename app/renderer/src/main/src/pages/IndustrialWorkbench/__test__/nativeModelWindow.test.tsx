import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { mountModelSettings } from '../nativeModels/bootstrap'

// 单测国际化替身返回翻译键；表单、通知、弹窗和保存均使用原版组件。
vi.mock('@/components/configNetwork/modelDesktopExtras', () => import('../nativeModels/ModelResponsePreview'))
vi.mock('@/services/electronBridge', async () => vi.importActual('../../../services/electronBridge'))

it('原生设置加载引擎主模型，打开同一套第三方应用表单，不需要通用桌面桥', async () => {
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
  const element = document.body.appendChild(document.createElement('div'))
  const root = createRoot(element)
  try {
    await act(async () => {
      await mountModelSettings(root)
    })
    expect(await screen.findByText('workshop-primary', {}, { timeout: 8000 })).toBeTruthy()
    expect(invoke).toHaveBeenCalledWith('GetAIGlobalConfig')
    fireEvent.click(screen.getByRole('button', { name: 'YakitButton.add' }))
    expect(await screen.findByText('AIModelList.addThirdPartyApp', {}, { timeout: 8000 })).toBeTruthy()
    await waitFor(() => expect(invoke.mock.calls.some(([m]) => m === 'GetAIThirdPartyAppConfigTemplate')).toBe(true))
    const field = (id: string) => document.querySelector<HTMLElement>('.ant-modal #' + id)!
    const input = (id: string, value: string) => fireEvent.change(field(id), { target: { value } })
    input('Type', 'openai')
    input('api_key', 'fixture-not-a-credential')
    input('model', 'industrial-ui-test')
    fireEvent.click(field('enable_endpoint'))
    input('endpoint', 'https://service.example/v1/chat/completions')
    fireEvent.click(screen.getByRole('button', { name: 'AIModelList.testAndAddBtn' }))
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
  } finally {
    await act(async () => root.unmount())
    element.remove()
    delete window.industrialModelHost
    vi.unstubAllGlobals()
  }
}, 25000)
