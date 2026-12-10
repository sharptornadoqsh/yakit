// @vitest-environment node
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { it, expect, vi } from 'vitest'

function harness(invoke = vi.fn(), legacy = false) {
  let bridge
  const ipc = Object.assign(new EventEmitter(), { invoke, send: vi.fn() })
  const electron = {
    ipcRenderer: ipc,
    contextBridge: {
      exposeInMainWorld(name, api) {
        expect(name).toBe('industrialDesktop')
        bridge = api
      },
    },
    webUtils: legacy ? undefined : { getPathForFile: (file) => '本地路径/' + file.name },
  }
  runInNewContext(readFileSync('app/main/industrialPreload.js', 'utf8'), {
    require: (id) => {
      expect(id).toBe('electron')
      return electron
    },
    crypto: { randomUUID: () => 'session-1' },
  })
  return { bridge, ipc }
}

it('旧版 Electron 的实际文件路径仍可送往图纸识别', async () => {
  const invoke = vi.fn()
  const { bridge } = harness(invoke, true)
  await bridge.identifyDrawing({ name: '零件.pdf', path: '图纸/零件.pdf' })
  expect(invoke).toHaveBeenCalledWith('industrial:identify-drawing', '图纸/零件.pdf')
})

it('连接通知不泄漏引擎凭据，工控页面仅获得业务接口', () => {
  const { bridge, ipc } = harness()
  const onConnected = vi.fn()
  expect(bridge.onConnected(onConnected)).toBeUndefined()
  ipc.emit('from-engineLinkWin', {}, { credential: '本地测试' })
  ipc.emit('from-engineLinkWin', {}, {})
  expect(onConnected.mock.calls).toEqual([[]])
  bridge.ready()
  expect(ipc.send).toHaveBeenCalledWith('main-win-uilayout-render-ok')
  expect(Object.keys(bridge).sort()).toEqual(
    [
      'ready',
      'onConnected',
      'listLibraries',
      'searchLibraryEntries',
      'extractLibrary',
      'exportLibraryPackage',
      'identifyDrawing',
      'exportPdf',
      'importLibraryPackage',
      'getEmbeddingSettings',
      'setEmbeddingSettings',
      'testEmbedding',
      'getChatSettings',
      'setChatSettings',
      'testChat',
      'inspectLibrary',
      'askKnowledge',
      'listExtractionJobs',
      'onExtractionJob',
      'retryExtractionJob',
      'pauseExtractionJob',
      'getLibraryGraph',
      'listKnowledgeDependencies',
      'installKnowledgeDependency',
      'startLocalEmbedding',
    ].sort(),
  )
})

it('仅转发本次建库进度，失败仍解绑监听并保留错误', async () => {
  const invoke = vi.fn(async () => {
    ipc.emit('industrial-knowledge-progress', {}, { requestId: 'other', message: '其他任务' })
    ipc.emit('industrial-knowledge-progress', {}, { requestId: 'session-1', message: '读取规则' })
    throw Error('引擎不可用')
  })
  const { bridge, ipc } = harness(invoke)
  const progress = vi.fn()
  await expect(bridge.extractLibrary('本件规范', [{ name: '说明.md' }], progress)).rejects.toThrow('引擎不可用')
  expect(invoke).toHaveBeenCalledWith('industrial-knowledge-extract', {
    name: '本件规范',
    paths: ['本地路径/说明.md'],
    requestId: 'session-1',
  })
  expect(progress.mock.calls).toEqual([['读取规则']])
  expect(ipc.listenerCount('industrial-knowledge-progress')).toBe(0)
})
