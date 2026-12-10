// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import handlers from '../handlers/industrialKnowledge'

const { listLibraries, searchLibraryEntries, extractLibrary, importLibraryPackage, exportLibraryPackage } =
  handlers.knowledgeService
const kb = { ID: '41', KnowledgeBaseName: '工装规范', Tags: ['工控资料'] }
const entry = {
  ID: '27',
  KnowledgeBaseId: '41',
  HiddenIndex: 'h27',
  KnowledgeTitle: '规则',
  KnowledgeDetails: '试验条款',
  SourcePage: 2,
}
const unary = (fn) => vi.fn((request, _options, done) => done(null, fn(request)))
let dir, file
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'industrial-knowledge-'))
  file = path.join(dir, '规程.md')
  writeFileSync(file, '人工规则，仅用于测试')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function clientFixture({ initial = false, secondStage = false, errorLog, cross = false } = {}) {
  const entries = initial ? [entry] : []
  return {
    getChannel: () => ({ getTarget: () => 'dns:127.0.0.1:9016' }),
    GetKnowledgeBase: unary(() => ({ KnowledgeBases: [kb], Total: 1 })),
    CreateKnowledgeBaseV2: unary(() => ({ IsSuccess: true, KnowledgeBase: kb })),
    GetYakScriptByName: unary(({ Name }) => ({ ScriptName: Name, Type: 'yak', IsCorePlugin: true })),
    SearchKnowledgeBaseEntry: unary(() => ({
      KnowledgeBaseEntries: entries.map((item) => (cross ? { ...item, KnowledgeBaseId: '99' } : item)),
      Total: entries.length,
    })),
    DebugPlugin: vi.fn(({ PluginName }) => {
      const stream = new EventEmitter()
      queueMicrotask(() => {
        if (errorLog) stream.emit('data', { IsMessage: true, Message: Buffer.from(JSON.stringify(errorLog)) })
        if (!entries.length && (!secondStage || PluginName === '构建知识条目')) entries.push(entry)
        stream.emit('end')
      })
      return stream
    }),
    UpdateKnowledgeBase: unary(() => ({ Ok: true })),
    DeleteKnowledgeBase: unary(() => ({ Ok: true })),
  }
}

describe('工控知识库适配', () => {
  it('原生对话框取消时不调用引擎导入或导出', async () => {
    const client = clientFixture()
    const cancel = async () => ({ canceled: true })
    await expect(importLibraryPackage(client, '', cancel)).resolves.toEqual({ canceled: true })
    await expect(exportLibraryPackage(client, kb.ID, cancel)).resolves.toEqual({ canceled: true })
  })

  it('导入只接受原生 .rag 包，禁止覆盖已存在的名称（包括非首项）', async () => {
    const client = clientFixture()
    const rag = path.join(dir, '工装规范.rag')
    writeFileSync(rag, '测试包')
    client.GetKnowledgeBaseNameList = unary(() => ({ KnowledgeBaseNames: ['第一库', '工装规范'] }))
    client.ImportKnowledgeBase = vi.fn()
    const pick = async () => ({ canceled: false, filePaths: [rag] })
    await expect(importLibraryPackage(client, '', pick)).rejects.toThrow('已存在同名')
    await expect(importLibraryPackage(client, '', async () => ({ filePaths: [file] }))).rejects.toThrow('.rag')
    expect(client.ImportKnowledgeBase).not.toHaveBeenCalled()
    client.GetKnowledgeBaseNameList = unary(() => ({ KnowledgeBaseNames: [] }))
    client.ImportKnowledgeBase.mockImplementation(() => {
      const stream = new EventEmitter()
      queueMicrotask(() => stream.emit('end'))
      return stream
    })
    await expect(importLibraryPackage(client, undefined, pick)).resolves.toEqual({
      canceled: false,
      id: '41',
      name: '工装规范',
    })
    expect(client.ImportKnowledgeBase.mock.calls[0][0]).toEqual({ InputPath: rag, NewKnowledgeBaseName: '工装规范' })
  })

  it('导出固定目标库；不覆盖同名旧包，流错误后不留下半成品', async () => {
    const client = clientFixture()
    const target = path.join(dir, '验收.rag')
    const pick = async () => ({ canceled: false, filePath: target })
    let reportError = true
    client.ExportKnowledgeBase = vi.fn(({ TargetPath }) => {
      const stream = new EventEmitter()
      queueMicrotask(() => {
        writeFileSync(TargetPath, '测试归档')
        if (reportError) stream.emit('data', { MessageType: 'error', Message: '导出中止' })
        stream.emit('end')
      })
      return stream
    })
    await expect(exportLibraryPackage(client, '41', pick)).rejects.toThrow('导出中止')
    expect(existsSync(target)).toBe(false)
    expect(existsSync(client.ExportKnowledgeBase.mock.calls[0][0].TargetPath)).toBe(false)
    reportError = false
    await expect(exportLibraryPackage(client, '41', pick)).resolves.toEqual({ canceled: false, fileName: '验收.rag' })
    writeFileSync(target, '原有归档')
    await expect(exportLibraryPackage(client, '41', pick)).rejects.toThrow('目标文件已存在')
    expect(readFileSync(target, 'utf8')).toBe('原有归档')
  })
  it('只在指定知识库执行关键词查询，保留条目标识和真实页码', async () => {
    const client = clientFixture({ initial: true })
    expect(await listLibraries(client)).toEqual([{ id: '41', name: '工装规范' }])
    expect(await searchLibraryEntries(client, '41', '规则')).toEqual([
      { id: 'h27', libraryId: '41', title: '规则', text: '试验条款', page: 2 },
    ])
    expect(client.SearchKnowledgeBaseEntry.mock.calls[0][0].Filter).toEqual({ KnowledgeBaseId: '41', Keyword: '规则' })
    await expect(searchLibraryEntries(client, '', '规则')).rejects.toThrow('标识')
    await expect(searchLibraryEntries(clientFixture({ initial: true, cross: true }), '41', '')).rejects.toThrow(
      '其他知识库',
    )
  })

  it.each([false, true])('查回有效条目后才登记成功，按需使用固定内置插件（补提取：%s）', async (secondStage) => {
    const client = clientFixture({ secondStage })
    const progress = vi.fn()
    await extractLibrary(client, { name: '工装规范', paths: [file] }, progress)
    expect(client.DebugPlugin.mock.calls.map(([p]) => p.PluginName)).toEqual(
      secondStage ? ['构建知识库', '构建知识条目'] : ['构建知识库'],
    )
    const committed = client.UpdateKnowledgeBase.mock.calls[0][0]
    expect(committed.KnowledgeBaseId).toBe('41')
    expect(JSON.parse(committed.KnowledgeBaseDescription).sources[0]).toMatchObject({
      name: '规程.md',
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    expect(progress.mock.calls.at(-1)[0]).toContain('1 条')
  })

  it.each([
    { type: 'log', content: { level: 'error', data: '缺少可用模型' } },
    { type: 'log', content: { level: 'feature-status-card-data', data: JSON.stringify({ data: 'ERR: 服务不可用' }) } },
  ])('流正常结束也不会吞掉错误状态', async (errorLog) => {
    const client = clientFixture({ errorLog })
    await expect(extractLibrary(client, { name: '工装规范', paths: [file] }, vi.fn())).rejects.toThrow(
      /缺少可用模型|服务不可用/,
    )
    expect(client.UpdateKnowledgeBase).not.toHaveBeenCalled()
    expect(client.DeleteKnowledgeBase.mock.calls[0][0]).toEqual({ KnowledgeBaseId: '41' })
  })

  it('没有条目时拒绝成功，已存在的库不会删除', async () => {
    const client = clientFixture()
    client.SearchKnowledgeBaseEntry = unary(() => ({ KnowledgeBaseEntries: [], Total: 0 }))
    await expect(extractLibrary(client, { name: '工装规范', paths: [file] }, vi.fn())).rejects.toThrow('可查回')
    const existing = clientFixture()
    existing.CreateKnowledgeBaseV2 = unary(() => ({ IsSuccess: false, Message: '知识库已存在' }))
    await expect(extractLibrary(existing, { name: '工装规范', paths: [file] }, vi.fn())).rejects.toThrow('已存在')
    expect(existing.DeleteKnowledgeBase).not.toHaveBeenCalled()
  })

  it('拒绝执行同名自定义脚本；向远程引擎提交本地路径之前中止', async () => {
    const client = clientFixture()
    client.GetYakScriptByName = unary(({ Name }) => ({ ScriptName: Name, Type: 'yak', IsCorePlugin: false }))
    await expect(extractLibrary(client, { name: '工装规范', paths: [file] }, vi.fn())).rejects.toThrow('内置插件')
    expect(client.DebugPlugin).not.toHaveBeenCalled()
    const remote = clientFixture()
    remote.getChannel = () => ({ getTarget: () => 'dns:engine.example:443' })
    await expect(extractLibrary(remote, { name: '工装规范', paths: [file] }, vi.fn())).rejects.toThrow('本机引擎')
    expect(remote.CreateKnowledgeBaseV2).not.toHaveBeenCalled()
  })
})
