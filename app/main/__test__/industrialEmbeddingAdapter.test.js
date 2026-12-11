// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import AdmZip from 'adm-zip'
import { runIndustrialExtraction, searchIndustrialVectors } from '../handlers/industrialEmbeddingAdapter'
import { readSourceSections } from '../handlers/industrialSourceSections'

const dirs = []
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop(), { recursive: true, force: true })
})
async function fixture(name = '标准.md', text = '工位 A 采用夹具 B。') {
  const dir = await mkdtemp(path.join(tmpdir(), 'industrial-evidence-'))
  dirs.push(dir)
  const file = path.join(dir, name)
  await writeFile(file, text)
  return file
}
function setup() {
  const createId = randomUUID(),
    id = randomUUID(),
    stages = []
  const input = { libraryId: '91', libraryName: '测试库', creationToken: createId }
  const unary = (fn) => vi.fn((v, opts, cb) => cb(null, fn(v)))
  const client = {
    getChannel: () => ({ getTarget: () => 'dns:127.0.0.1:39016' }),
    Version: unary(() => ({ Version: '1.4.9-beta10' })),
    GetKnowledgeBase: unary(() => ({
      KnowledgeBases: [{ ID: 91, KnowledgeBaseName: '测试库', Tags: ['industrial-job:' + createId] }],
    })),
    SearchKnowledgeBaseEntry: unary(() => ({
      KnowledgeBaseEntries: [
        { HiddenIndex: id, KnowledgeBaseId: '91', KnowledgeTitle: '工装', KnowledgeDetails: '工位 A 采用夹具 B。' },
      ],
    })),
    DebugPlugin: vi.fn((request) => {
      const stream = new EventEmitter()
      const { port, ticket } = Object.fromEntries(request.ExecParams.map(({ Key, Value }) => [Key, Value]))
      const send = async (route, obj, bearer = ticket) =>
        fetch('http://127.0.0.1:' + port + route, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + bearer },
          body: JSON.stringify(obj),
        })
      setImmediate(async () => {
        try {
          expect((await send('/params', {}, 'wrong')).status).toBe(403)
          const p = await (await send('/params', {})).json()
          const write = p.mode === 'write'
          const n = write ? p.entries.length : 0,
            e = write ? p.entries.reduce((sum, row) => sum + row.entities.length, 0) : 0,
            r = write ? p.entries.reduce((sum, row) => sum + row.relations.length, 0) : 0
          const vectors = write ? n + e + r : 1
          for (let i = 0; i < vectors; i++) {
            const response = await send('/embed', { input: write ? p.entries[0].quote : p.query })
            if (!response.ok) throw new Error('嵌入失败')
          }
          await send(
            '/done',
            write
              ? {
                  written: n,
                  entryIds: p.entries.map((_, i) => (i === 0 ? id : randomUUID())),
                  deltas: { entries: n, entities: e, relations: r, vectors },
                }
              : { hits: [{ id, score: 0.82 }] },
          )
          stream.emit('end')
        } catch (e) {
          stream.emit('error', e)
        }
      })
      return stream
    }),
  }
  const provider = {
    model: 'example-embed',
    profileId: 'private-one',
    dimension: 3,
    chatModel: 'example-chat',
    embed: vi.fn(async () => [[1, 0, 0]]),
    chat: vi.fn(async () =>
      JSON.stringify({
        entries: [
          {
            title: '夹具',
            quote: '工位 A 采用夹具 B。',
            entities: [
              { name: '工位 A', type: '工位' },
              { name: '夹具 B', type: '工装' },
            ],
            relations: [{ from: '工位 A', to: '夹具 B', type: '采用' }],
          },
        ],
      }),
    ),
  }
  return { input, id, client, provider, stages }
}
describe('工控模型适配边界', () => {
  it('单个切片的 36 条独立引文逐条验证，不截断到 32 条', async () => {
    const { input, client, provider } = setup()
    const entries = Array.from({ length: 36 }, (_, i) => ({
      title: '要求' + i,
      quote: '工件' + i + '需检验。',
      entities: [{ name: '工件' + i, type: '部件' }],
      relations: [],
    }))
    provider.chat.mockResolvedValue(JSON.stringify({ entries }))
    const filePath = await fixture('逐项.md', entries.map((e) => e.quote).join('\n'))
    await expect(runIndustrialExtraction(client, { ...input, filePath }, provider)).resolves.toMatchObject({
      chunks: 1,
      entries: 36,
      entities: 36,
      vectors: 72,
    })
    expect(provider.chat).toHaveBeenCalledTimes(1)
  })
  it('文档条目超过总预算立即报错，不启用写入', async () => {
    const { input, client, provider } = setup()
    provider.chat.mockResolvedValue(JSON.stringify({ entries: Array(4097).fill({}) }))
    await expect(runIndustrialExtraction(client, { ...input, filePath: await fixture() }, provider)).rejects.toThrow(
      '条目过多',
    )
    expect(client.DebugPlugin).not.toHaveBeenCalled()
  })
  it.each([
    ['full', 2, 1, 4],
    ['knowledge', 0, 0, 1],
  ])('受控 %s 萃取按回读数量记账，不暴露提供方配置', async (buildMode, entities, relations, vectors) => {
    const { input, id, client, provider, stages } = setup()
    const result = await runIndustrialExtraction(
      client,
      { ...input, buildMode, filePath: await fixture() },
      provider,
      (s) => stages.push(s),
    )
    expect(result).toMatchObject({ chunks: 1, entries: 1, entities, relations, vectors, entryIds: [id] })
    expect(stages).toEqual(['source_read', 'chunking', 'model_request', 'model_response'])
    expect(client.DebugPlugin.mock.calls[0][0].ExecParams.map((v) => v.Key)).toEqual(['port', 'ticket'])
    expect(provider.embed).toHaveBeenCalledTimes(vectors)
  })
  it('原文不匹配或缺少 Memfit 生成模型时不发起任何引擎写入', async () => {
    const { input, client, provider } = setup(),
      params = { ...input, filePath: await fixture() }
    await expect(runIndustrialExtraction(client, params, { ...provider, chat: undefined })).rejects.toThrow(
      'Memfit 生成模型',
    )
    provider.chat.mockResolvedValue('{"entries":[{"title":"条款","quote":"补造的数值","entities":[],"relations":[]}]}')
    await expect(runIndustrialExtraction(client, params, provider)).rejects.toThrow('逐字核对')
    expect(client.DebugPlugin).not.toHaveBeenCalled()
  })
  it('来源、版本、目标库和向量原文的身份不一致均拒绝', async () => {
    const { input, id, client, provider } = setup()
    const query = { ...input, query: '单元测试' }
    const found = await searchIndustrialVectors(client, query, provider)
    expect(found[0]).toEqual({ id, libraryId: '91', score: 0.82, title: '工装', text: '工位 A 采用夹具 B。' })
    expect(client.SearchKnowledgeBaseEntry.mock.calls[0][0].Filter).toEqual({
      KnowledgeBaseId: '91',
      HiddenIndex: [id],
    })
    client.SearchKnowledgeBaseEntry.mockImplementation((_, _opts, cb) =>
      cb(null, { KnowledgeBaseEntries: [{ HiddenIndex: id, KnowledgeBaseId: '99' }] }),
    )
    await expect(searchIndustrialVectors(client, query, provider)).rejects.toThrow('归属')
    client.Version.mockImplementation((_, _opts, cb) => cb(null, { Version: 'older' }))
    await expect(searchIndustrialVectors(client, query, provider)).rejects.toThrow('beta10')
  })
  it('不接受错误向量长度，不把失败报告为成功', async () => {
    const { input, client, provider } = setup()
    provider.embed.mockResolvedValue([[1]])
    await expect(runIndustrialExtraction(client, { ...input, filePath: await fixture() }, provider)).rejects.toThrow(
      '维度',
    )
  })
  it('本地读取明文 Word 段落及 Excel 表头、行号，不执行公式', async () => {
    const doc = new AdmZip()
    doc.addFile(
      'word/document.xml',
      Buffer.from('<w:document><w:body><w:p><w:r><w:t>专用规范</w:t></w:r></w:p></w:body></w:document>'),
    )
    const word = await readSourceSections(await fixture('规范.docx', doc.toBuffer()))
    expect(word.chunks[0]).toEqual({ location: '段 1', text: '专用规范' })
    const x = new AdmZip()
    x.addFile('xl/workbook.xml', Buffer.from('<workbook><sheets><sheet name="工时" r:id="r1"/></sheets></workbook>'))
    x.addFile(
      'xl/_rels/workbook.xml.rels',
      Buffer.from('<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>'),
    )
    x.addFile(
      'xl/worksheets/sheet1.xml',
      Buffer.from(
        '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>分钟</t></is></c></row><row r="2"><c r="A2"><v>8</v></c></row></sheetData></worksheet>',
      ),
    )
    const sheet = await readSourceSections(await fixture('工时.xlsx', x.toBuffer()))
    expect(sheet.chunks[0].text).toContain('A2 分钟：8')
    expect(sheet.chunks[0].location).toContain('工时 / 行 2')
  })
})
