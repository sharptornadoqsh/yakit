const { preloadPath } = require('../runtimePaths')
const methods = new Set([
  'GetAIGlobalConfig',
  'SetAIGlobalConfig',
  'GetAIThirdPartyAppConfigTemplate',
  'QueryAIProvider',
  'ListAiModel',
  'AIConfigHealthCheck',
  'ProbeReasoningEffort',
  'ProbeModelVision',
])
const isScript = (cfg) =>
  String(cfg?.Type || cfg?.type || '')
    .trim()
    .toLowerCase() === 'yak-script'
async function invokeModel(rpc, client, method, params = {}) {
  if (!methods.has(method)) throw new Error('该操作不属于模型设置。')
  const config = method === 'ListAiModel' ? JSON.parse(params.Config || '{}') : params.Config
  if (
    isScript(config) ||
    (method === 'SetAIGlobalConfig' &&
      ['IntelligentModels', 'LightweightModels', 'VisionModels'].some((k) =>
        params[k]?.some((m) => isScript(m.Provider)),
      ))
  ) {
    throw new Error('工控场景只使用推理服务，不执行脚本模型。')
  }
  const result = await rpc(
    client,
    method,
    params,
    ['AIConfigHealthCheck', 'ProbeReasoningEffort', 'ProbeModelVision'].includes(method) ? 120_000 : 30_000,
  )
  if (method === 'GetAIThirdPartyAppConfigTemplate')
    return { ...result, Templates: (result.Templates || []).filter((t) => !isScript(t) && !isScript({ Type: t.Name })) }
  return result
}
function registerModelWindow(win, { ipcMain, BrowserWindow }, getClient, rpc, assertTrustedAppSender) {
  let panel
  let loading
  let location
  ipcMain.handle('industrial-native-model-request', (event, method, params) => {
    assertTrustedAppSender(event, 'industrial-native-model-request')
    if (
      !panel ||
      panel.isDestroyed() ||
      event.sender !== panel.webContents ||
      event.senderFrame !== panel.webContents.mainFrame ||
      event.senderFrame.url !== location
    )
      throw new Error('仅原生模型设置窗口可以操作模型。')
    return invokeModel(rpc, getClient(), method, params)
  })
  return async () => {
    if (panel && !panel.isDestroyed()) {
      await loading
      if (panel.isMinimized()) panel.restore()
      panel.focus()
      return
    }
    const url = new URL(win.webContents.getURL())
    url.hash = ''
    url.search = '?industrial-panel=models'
    location = url.href
    const dialog = new BrowserWindow({
      parent: win,
      width: 980,
      height: 790,
      minWidth: 620,
      title: 'Memfit · 模型设置',
      show: false,
      autoHideMenuBar: true,
      webPreferences: {
        preload: preloadPath('industrial'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        additionalArguments: ['--industrial-native-models'],
      },
    })
    panel = dialog
    dialog.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    dialog.webContents.on('will-navigate', (event, target) => {
      if (target !== location) event.preventDefault()
    })
    dialog.once('closed', () => {
      if (panel === dialog) panel = undefined
    })
    loading = dialog.loadURL(location)
    try {
      await loading
      if (!dialog.isDestroyed()) dialog.show()
    } catch (error) {
      if (!dialog.isDestroyed()) dialog.destroy()
      throw error
    }
  }
}
module.exports = { registerModelWindow, invokeModel }
