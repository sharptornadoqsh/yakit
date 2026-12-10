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
  getLibraryGraph: (id, selectedIds, depth) =>
    ipcRenderer.invoke('industrial-library-graph', { id, selectedIds, depth }),
  listKnowledgeDependencies: () => ipcRenderer.invoke('industrial-dependencies-list'),
  installKnowledgeDependency: (name) => ipcRenderer.invoke('industrial-dependencies-install', name),
  startLocalEmbedding: () => ipcRenderer.invoke('industrial-local-embedding-start'),
  getEmbeddingSettings: () => ipcRenderer.invoke('industrial-model-embedding-get'),
  setEmbeddingSettings: (v) => ipcRenderer.invoke('industrial-model-embedding-set', v),
  testEmbedding: () => ipcRenderer.invoke('industrial-model-embedding-test'),
  getChatSettings: () => ipcRenderer.invoke('industrial-model-chat-get'),
  setChatSettings: (v) => ipcRenderer.invoke('industrial-model-chat-set', v),
  testChat: () => ipcRenderer.invoke('industrial-model-chat-test'),
  inspectLibrary: (id, tab, page, keyword) =>
    ipcRenderer.invoke('industrial-library-inspect', { id, tab, page, keyword }),
  askKnowledge: (ids, question, useModel) =>
    ipcRenderer.invoke('industrial-library-answer', { ids, question, useModel }),
  listExtractionJobs: () => ipcRenderer.invoke('industrial-jobs-list'),
  retryExtractionJob: (id) => ipcRenderer.invoke('industrial-jobs-retry', id),
  pauseExtractionJob: (id) => ipcRenderer.invoke('industrial-jobs-pause', id),
  onExtractionJob: (callback) => {
    const listener = (_event, job) => callback(job)
    ipcRenderer.on('industrial-job-changed', listener)
    return () => {
      ipcRenderer.removeListener('industrial-job-changed', listener)
    }
  },
  importLibraryPackage: (name) => ipcRenderer.invoke('industrial-library-import', { name }),
  exportLibraryPackage: (libraryId) => ipcRenderer.invoke('industrial-library-export', { libraryId }),
  searchLibraryEntries: (libraryId, keyword) =>
    ipcRenderer.invoke('industrial-knowledge-search', { libraryId, keyword }),
  identifyDrawing: (file) => ipcRenderer.invoke('industrial:identify-drawing', filePath(file)),
  exportPdf: () => ipcRenderer.invoke('industrial:export-pdf'),
  async extractLibrary(name, files, onProgress, options) {
    const paths = files.map(filePath)
    const requestId = globalThis.crypto.randomUUID()
    const progress = (_event, data) => {
      if (data.requestId === requestId) onProgress(data.message)
    }
    ipcRenderer.on('industrial-knowledge-progress', progress)
    try {
      await ipcRenderer.invoke('industrial-knowledge-extract', {
        name,
        paths,
        requestId,
        ...(options ? { options } : {}),
      })
    } finally {
      ipcRenderer.removeListener('industrial-knowledge-progress', progress)
    }
  },
})

ipcRenderer.on('close-windows-renderer', () => {
  void ipcRenderer.invoke('app-exit', { showCloseMessageBox: true, isMemfit: true, isIRify: false })
})
