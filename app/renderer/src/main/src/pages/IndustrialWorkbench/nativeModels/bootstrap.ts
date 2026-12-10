import type { Root } from 'react-dom/client'

// 原组件同步读取 Electron 兼容入口；只有设置子窗会安装此受限宿主。
export async function mountModelSettings(root: Root) {
  const host = window.industrialModelHost
  if (!host) throw new Error('未连接模型设置窗口。')
  Object.defineProperty(window, 'require', {
    value: (name: string) => (name === 'electron' ? { ipcRenderer: { invoke: host.invoke } } : undefined),
  })
  Object.defineProperty(window, 'yakitBridge', {
    value: {
      clipboard: { setText: (s: string) => navigator.clipboard.writeText(s) },
      theme: {
        setTheme: (value: string) => {
          document.documentElement.dataset.theme =
            value === 'system' ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : value
        },
      },
      // 原表单可以发出桌面调试日志；这个窗口不转存包含模型配置的诊断内容。
      logs: { debugPrintLog: () => {} },
      cache: {
        getRemoteKey: (key: string) => Promise.resolve(sessionStorage.getItem('model-ui:' + key) || ''),
        setRemoteKey: (key: string, value: string) => {
          sessionStorage.setItem('model-ui:' + key, value)
          return Promise.resolve()
        },
      },
    },
  })
  const { renderNativeSettings } = await import('./NativeModelSettings')
  renderNativeSettings(root)
}
