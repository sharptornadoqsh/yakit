const { createHash } = require('node:crypto')

const digest = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const pagination = (page, limit) => ({ Page: page, Limit: limit, OrderBy: 'id', Order: 'asc' })
function libraryViews(rpc, readEntries, validId, pendingTag) {
  async function get(client, rawId, allowPending = false) {
    const id = validId(rawId)
    const res = await rpc(client, 'GetKnowledgeBase', { KnowledgeBaseId: id, Pagination: pagination(1, 1) })
    const row = res.KnowledgeBases?.find((k) => String(k.ID) === id)
    if (!row || (!allowPending && row.Tags?.includes(pendingTag))) throw new Error('知识库不存在或尚未通过回读核验。')
    return row
  }
  async function pageOf(client, lib, tab, page, limit, keyword = '') {
    const id = String(lib.ID),
      name = lib.KnowledgeBaseName
    if (tab === 'knowledge') {
      const { entries, total, size } = await readEntries(client, id, keyword, limit, page)
      return { rows: entries.map((e) => ({ ...e, fingerprint: digest([e.title, e.text, e.page]) })), total, size }
    }
    if (tab === 'entities' || tab === 'relations') {
      const bases = await rpc(client, 'ListEntityRepository', {})
      const matches = (bases.EntityRepositories || []).filter((b) => b.Name === name)
      if (!matches.length) return { rows: [], total: 0, size: 0 }
      if (matches.length !== 1 || !matches[0].HiddenIndex) throw new Error('实体库身份不唯一，已停止查询。')
      const index = matches[0].HiddenIndex
      if (tab === 'relations') {
        const r = await rpc(client, 'QueryRelationship', {
          Filter: { BaseIndex: index },
          Pagination: pagination(page, limit),
        })
        const rows = (r.Relationships || []).map((e) => {
          if (e.RepositoryUUID && e.RepositoryUUID !== index) throw new Error('关系不属于所选实体库。')
          return { id: String(e.UUID || e.ID), fingerprint: digest(e) }
        })
        return { rows, total: Number(r.Total ?? rows.length), size: rows.length }
      }
      const r = await rpc(client, 'QueryEntity', {
        Filter: { BaseIndex: index, ReposName: name, ...(keyword ? { Keywords: [keyword] } : {}) },
        Pagination: pagination(page, limit),
      })
      const rows = (r.Entities || []).map((e) => {
        if (e.BaseIndex !== index) throw new Error('拒绝来自其他实体库的记录。')
        return {
          id: String(e.HiddenIndex || e.ID),
          title: e.Name || '',
          type: e.Type || '',
          text: e.Description || '',
          details: (e.Attributes || [])
            .slice(0, 20)
            .map((a) => ({ label: String(a.Key || '属性').slice(0, 100), value: String(a.Value || '').slice(0, 400) })),
          fingerprint: digest([e.Name, e.Type, e.Description, e.Attributes, e.Rationale]),
        }
      })
      return { rows, total: Number(r.Total ?? rows.length), size: rows.length }
    }
    if (tab !== 'vectors') throw new Error('未知的知识库视图。')
    const filter = { CollectionName: name, Keyword: keyword }
    const r = await rpc(client, 'ListVectorStoreEntries', {
      ...filter,
      Filter: filter,
      Pagination: pagination(page, limit),
    })
    const rows = (r.Entries || []).map((v) => {
      let m
      try {
        m = JSON.parse(v.Metadata)
      } catch {}
      const details = [
        ['来源文件', m?.source_name],
        ['原文位置', m?.source_location],
        ['来源指纹', m?.source_sha256],
        ['返回的向量维度', v.Embedding?.length],
      ]
        .filter(([, val]) => Boolean(val))
        .map(([label, value]) => ({ label, value: String(value).slice(0, 400) }))
      return {
        id: String(v.UID || v.ID),
        title: String(v.UID || v.ID),
        text: v.Content || '',
        details,
        type: v.DocumentType || '',
        fingerprint: digest([v.Content, v.Metadata, v.DocumentType, v.Embedding, v.RelatedEntities]),
      }
    })
    return { rows, total: Number(r.Total ?? rows.length), size: rows.length }
  }
  async function inspect(client, id, tab, page = 1, keyword = '') {
    if (
      !['entities', 'knowledge', 'vectors'].includes(tab) ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > 100000 ||
      typeof keyword !== 'string' ||
      keyword.length > 256
    )
      throw new Error('分页或检索词无效。')
    const lib = await get(client, id)
    const part = await pageOf(client, lib, tab, page, 20, keyword.trim())
    return { rows: part.rows.map(({ fingerprint: _digest, ...row }) => row), total: part.total, page, pageSize: 20 }
  }
  // 中断后若无法证明没有部分写入，宁可标“需要重建”，不能重新执行不确定的写入。
  async function inventory(client, lib) {
    const tables = {}
    for (const tab of ['knowledge', 'entities', 'relations', 'vectors']) {
      const table = new Map()
      for (let p = 1; ; p++) {
        const chunk = await pageOf(client, lib, tab, p, 100)
        for (const row of chunk.rows) {
          if (!row.id || table.has(row.id)) throw new Error('临时库在校验期间发生了变化。')
          table.set(row.id, row.fingerprint)
        }
        if (chunk.size < 100 || p * 100 >= chunk.total) break
      }
      tables[tab] = table
    }
    return {
      tables,
      fingerprint: digest(Object.values(tables).map((t) => [...t].sort((a, b) => a[0].localeCompare(b[0])))),
    }
  }
  async function graph(client, id, selected = [], depth = 1) {
    if (
      !Array.isArray(selected) ||
      selected.length > 3 ||
      selected.some((s) => typeof s !== 'string' || !s || s.length > 200) ||
      ![1, 2].includes(depth)
    )
      throw new Error('请选择 1 至 3 个本库实体，图谱深度为 1 或 2。')
    const lib = await get(client, id)
    const repos = (await rpc(client, 'ListEntityRepository', {})).EntityRepositories || []
    const base = repos.filter((r) => r.Name === lib.KnowledgeBaseName)
    const empty = { nodes: [], edges: [], truncated: false }
    if (!base.length) return empty
    if (base.length !== 1 || !base[0].HiddenIndex) throw new Error('实体库身份不明确。')
    const BaseIndex = base[0].HiddenIndex
    const starts =
      (
        await rpc(client, 'QueryEntity', {
          Filter: { BaseIndex, ...(selected.length ? { HiddenIndex: selected } : {}) },
          Pagination: pagination(1, selected.length || 1),
        })
      ).Entities || []
    if (starts.some((e) => e.BaseIndex !== BaseIndex) || selected.some((s) => !starts.some((e) => e.HiddenIndex === s)))
      throw new Error('未找到所选知识库中的起点实体。')
    if (!starts.length) return empty
    const r = await rpc(client, 'QuerySubERM', {
      Filter: { BaseIndex, HiddenIndex: starts.map((e) => e.HiddenIndex) },
      Depth: depth,
    })
    const native = new Map(
      [...starts, ...(r.Entities || [])]
        .filter((e) => e.BaseIndex === BaseIndex && e.HiddenIndex)
        .map((e) => [e.HiddenIndex, e]),
    )
    const nodes = [...native].slice(0, 64).map(([id, e]) => ({ id, label: e.Name || id, type: e.Type || '' }))
    const allowed = new Set(nodes.map((e) => e.id))
    const idMap = new Map([...native].map(([id, e]) => [String(e.ID), id]))
    const visible = (r.Relationships || []).flatMap((e) => {
      const from = e.SourceEntityIndex || idMap.get(String(e.SourceEntityID)),
        to = e.TargetEntityIndex || idMap.get(String(e.TargetEntityID))
      return allowed.has(from) && allowed.has(to) ? [{ from, to, label: e.Type || '关联' }] : []
    })
    return { nodes, edges: visible.slice(0, 160), truncated: native.size > nodes.length || visible.length > 160 }
  }
  return { get, inspect, inventory, graph }
}
module.exports = { libraryViews }
