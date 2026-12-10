// @vitest-environment node
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createKnowledgeRuntime } from '../handlers/industrialKnowledgeRuntime'
import { runtimePorts } from '../handlers/industrialKnowledge'

let dir, files
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'industrial-runtime-'))
  files = ['资料一', '资料二'].map((x) => path.join(dir, x + '.md'))
  await Promise.all(files.map((f, i) => fs.writeFile(f, '单测资料 ' + i)))
})
afterEach(() => fs.rm(dir, { force: true, recursive: true }))
function fixture() {
  const entries = [],
    vectors = [],
    requests = [],
    events = []
  const id = '4',
    profileId = 'a'.repeat(64)
  let kb
  const unary = (fn) => (p, _, cb) => {
    try {
      cb(null, fn(p))
    } catch (e) {
      cb(e)
    }
  }
  const client = {
    getChannel: () => ({ getTarget: () => '127.0.0.1:4222' }),
    GetKnowledgeBase: unary(() => ({ KnowledgeBases: kb ? [kb] : [], Total: kb ? 1 : 0 })),
    CreateKnowledgeBaseV2: unary((p) => {
      expect(kb).toBeUndefined()
      kb = { ID: id, KnowledgeBaseName: p.Name, Tags: p.Tags, KnowledgeBaseDescription: p.Description }
      return { IsSuccess: true, KnowledgeBase: kb }
    }),
    UpdateKnowledgeBase: unary((p) => {
      expect(p.KnowledgeBaseId).toBe(id)
      kb = { ...kb, Tags: p.Tags, KnowledgeBaseDescription: p.KnowledgeBaseDescription }
      return { Ok: true }
    }),
    ListEntityRepository: unary(() => ({ EntityRepositories: [] })),
    ListVectorStoreEntries: unary((p) => {
      expect(p.Filter.CollectionName).toBe(kb.KnowledgeBaseName)
      return { Entries: vectors, Total: vectors.length }
    }),
    SearchKnowledgeBaseEntry: unary((p) => {
      expect(p.Filter.KnowledgeBaseId).toBe(id)
      return { KnowledgeBaseEntries: entries, Total: entries.length }
    }),
  }
  const models = {
    getSettings: async () => ({ profileId }),
    openProvider: async (pid) => {
      expect(pid).toBe(profileId)
      return { model: '模型一', dimension: 2, revision: 'V1', embed: async () => [[1, 2]] }
    },
    getChatSettings: async () => ({ baseUrl: 'http://127.0.0.1/v1', model: '生成模型' }),
    openChat: async () => ({ model: '生成模型', chat: async () => '文本' }),
  }
  let failAt = 1
  const adapter = {
    runIndustrialExtraction: async (_c, opts) => {
      const i = files.indexOf(opts.filePath)
      requests.push(i)
      expect(kb.Tags).toContain('industrial-job:' + opts.creationToken)
      if (i === failAt) throw Error('向量服务连接超时')
      entries.push({
        ID: String(i + 1),
        HiddenIndex: '条目' + i,
        KnowledgeBaseId: id,
        KnowledgeTitle: '标题',
        KnowledgeDetails: '已核对原文' + i,
      })
      vectors.push({ ID: String(i + 1), UID: '向量' + i, Content: '内容' + i, Embedding: [1, 2] })
    },
    searchIndustrialVectors: vi.fn(async (_c, p, provider) => {
      expect(p.libraryId).toBe(id)
      expect(provider.model).toBe('模型一')
      return [{ id: '条目0', libraryId: id, title: '标题', text: '已核对原文0', score: 1 }]
    }),
  }
  const open = () =>
    createKnowledgeRuntime(
      { directory: path.join(dir, 'store'), models, adapter, onProgress: (j) => events.push(j) },
      runtimePorts,
    )
  return {
    client,
    open,
    requests,
    events,
    adapter,
    entries,
    pass: () => {
      failAt = -1
    },
    library: () => kb,
  }
}
it('第二份失败保留第一份回执，重启只处理未写文件；全部回读后才放行按库语义查询', async () => {
  const f = fixture()
  let api = f.open()
  try {
    await expect(api.begin(f.client, { name: '测试库', paths: files })).rejects.toThrow()
    const [first] = await api.jobs.list()
    expect(first.status).toBe('failed')
    expect(first.verifiedFiles).toBe(1)
    expect(f.library().Tags).toContain(runtimePorts.PENDING)
    expect(await api.jobs.get(first.id)).toMatchObject({ causeCode: 'embedding_timeout' })
    await expect(api.ask(f.client, { ids: ['4'], question: '标题' })).rejects.toThrow('回读核验')
    await api.jobs.close()
    api = f.open()
    f.pass()
    await api.retry(f.client, first.id)
    expect(f.requests).toEqual([0, 1, 1])
    expect((await api.jobs.get(first.id)).verifiedFiles).toBe(2)
    expect(f.library().Tags).not.toContain(runtimePorts.PENDING)
    const response = await api.ask(f.client, { ids: ['4'], question: '编号', useModel: false })
    expect(response.sources[0].text).toBe('已核对原文0')
    expect(f.adapter.searchIndustrialVectors).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(f.events)).not.toContain(dir)
  } finally {
    await api.jobs.close()
  }
})
