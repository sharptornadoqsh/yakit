// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { libraryViews } from '../handlers/industrialLibraryViews'
const home = { ID: '5', KnowledgeBaseName: '测试库', Tags: [] }
const first = { ID: '2', HiddenIndex: 'E1', BaseIndex: 'chosen', Name: '测试阀', Type: '部件' }
function fixture(extra = {}) {
  const replies = {
    GetKnowledgeBase: { KnowledgeBases: [home] },
    ListEntityRepository: { EntityRepositories: [{ Name: '测试库', HiddenIndex: 'chosen' }] },
    QueryEntity: { Entities: [first], Total: '1' },
    ListVectorStoreEntries: { Entries: [{ ID: 1, UID: 'V1', Content: '检索片段', DocumentType: '文档' }], Total: '1' },
    QuerySubERM: {
      Entities: [first, { ...first, ID: '3', HiddenIndex: 'E2', Name: '内件' }],
      Relationships: [{ SourceEntityID: 2, TargetEntityID: 3, Type: '包含' }],
    },
    ...extra,
  }
  const rpc = vi.fn(async (_, method) => replies[method])
  return { api: libraryViews(rpc, async () => ({ entries: [], size: 0, total: 0 }), String, '未就绪'), rpc }
}
it('实体与向量只看当前库，页码、名称与过滤器都传给真实协议', async () => {
  const { api, rpc } = fixture()
  const entity = await api.inspect({}, '5', 'entities', 2, '阀')
  expect(entity.rows[0]).toMatchObject({ id: 'E1', title: '测试阀' })
  expect(rpc).toHaveBeenCalledWith({}, 'QueryEntity', {
    Filter: { BaseIndex: 'chosen', ReposName: '测试库', Keywords: ['阀'] },
    Pagination: { Page: 2, Limit: 20, OrderBy: 'id', Order: 'asc' },
  })
  const vectors = await api.inspect({}, '5', 'vectors', 1, '测试')
  expect(vectors.rows[0]).toMatchObject({ id: 'V1', text: '检索片段' })
  expect(rpc).toHaveBeenCalledWith(
    {},
    'ListVectorStoreEntries',
    expect.objectContaining({ Filter: { CollectionName: '测试库', Keyword: '测试' } }),
  )
  await expect(api.inspect({}, '5', 'relations', 1, '')).rejects.toThrow('无效')
})
it('图谱关系指向已核对的库内端点，外库起点与非就绪库不展示', async () => {
  const { api } = fixture()
  const r = await api.graph({}, '5', ['E1'], 2)
  expect(r.edges).toEqual([{ from: 'E1', to: 'E2', label: '包含' }])
  expect(r.nodes.map((n) => n.label)).toEqual(['测试阀', '内件'])
  await expect(api.graph({}, '5', ['非本库实体'], 1)).rejects.toThrow('起点')
  const wrong = fixture({ QueryEntity: { Entities: [{ ...first, BaseIndex: 'other' }], Total: 1 } })
  await expect(wrong.api.inspect({}, '5', 'entities')).rejects.toThrow('其他')
  const hidden = fixture({ GetKnowledgeBase: { KnowledgeBases: [{ ...home, Tags: ['未就绪'] }] } })
  await expect(hidden.api.graph({}, '5', [], 1)).rejects.toThrow('尚未')
})
