const { contextBridge, ipcRenderer, webUtils } = require('electron')

// Electron 22 的 File 仍带有 path；新版仅接受由系统文件选择器返回的原生 File。
const filePath = (file) => (webUtils?.getPathForFile ? webUtils.getPathForFile(file) : file?.path || '')

// 只为文档工作台暴露业务操作，不将通用 IPC 或插件执行器交给页面。
contextBridge.exposeInMainWorld('industrialDesktop', {
  ready: () => ipcRenderer.send('main-win-uilayout-render-ok'),
  onConnected: (callback) => {
    ipcRenderer.once('from-engineLinkWin', () => callback())
  },
  listLibraries: () => ipcRenderer.invoke('industrial-knowledge-list'),
  importLibraryPackage: (name) => ipcRenderer.invoke('industrial-library-import', { name }),
  exportLibraryPackage: (libraryId) => ipcRenderer.invoke('industrial-library-export', { libraryId }),
  searchLibraryEntries: (libraryId, keyword) =>
    ipcRenderer.invoke('industrial-knowledge-search', { libraryId, keyword }),
  identifyDrawing: (file) => ipcRenderer.invoke('industrial:identify-drawing', filePath(file)),
  exportPdf: () => ipcRenderer.invoke('industrial:export-pdf'),
  async extractLibrary(name, files, onProgress) {
    const paths = files.map(filePath)
    const requestId = globalThis.crypto.randomUUID()
    const progress = (_event, data) => {
      if (data.requestId === requestId) onProgress(data.message)
    }
    ipcRenderer.on('industrial-knowledge-progress', progress)
    try {
      await ipcRenderer.invoke('industrial-knowledge-extract', { name, paths, requestId })
    } finally {
      ipcRenderer.removeListener('industrial-knowledge-progress', progress)
    }
  },
})

ipcRenderer.on('close-windows-renderer', () => {
  void ipcRenderer.invoke('app-exit', { showCloseMessageBox: true, isMemfit: true, isIRify: false })
})
