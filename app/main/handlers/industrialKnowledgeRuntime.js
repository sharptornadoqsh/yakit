const path = require('node:path')
const { createHash } = require('node:crypto')
const { createExtractionJobs } = require('./industrialExtractionJobs')
const { createEmbeddingService, ENGINE_PROFILE } = require('./industrialEmbedding')
const { libraryViews } = require('./industrialLibraryViews')
const { askKnowledge } = require('./industrialKnowledgeQA')

const SCHEMA = 'industrial.full.v2'
const hash = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex')
function classify(error) {
  if (error?.jobCode) return error
  const s = String(error?.message || error)
  const code = /beta10|引擎版本/.test(s)
    ? 'engine_version'
    : /明文|未识别|可识别正文|可核对的正文|表格格式|分辨率|文件格式|图片解码|需在 Windows/.test(s)
      ? 'source_format'
      : /没有有效|未提取到|逐字核对的原文|实体名称|实体清单|条目清单|未返回约定的 JSON/.test(s)
        ? 'generation_output'
        : /维度|dimension|模型名与/.test(s)
          ? 'embedding_dimension'
          : /401|403|鉴权|密钥|unauthenticated/i.test(s)
            ? 'embedding_auth'
            : /超时|deadline|timed?\s*out/i.test(s)
              ? 'embedding_timeout'
              : /生成模型|生成服务|聊天模型/.test(s)
                ? 'chat_unavailable'
                : /已存在|同名/.test(s)
                  ? 'name_conflict'
                  : /嵌入|embedding|向量|内网|模型服务/i.test(s)
                    ? 'embedding_unavailable'
                    : 'engine_connection'
  return Object.assign(new Error('知识任务未完成。'), { jobCode: code })
}
function metadata(lib) {
  try {
    const m = JSON.parse(lib.KnowledgeBaseDescription)
    return m?.schema === SCHEMA ? m : null
  } catch {
    return null
  }
}
function recipeOf(options = {}) {
  const buildMode = options.buildMode ?? 'full',
    granularity = options.granularity ?? 'Medium',
    tags = options.tags ?? []
  if (
    !['full', 'knowledge'].includes(buildMode) ||
    !['Fine', 'Medium', 'Coarse'].includes(granularity) ||
    !Array.isArray(tags) ||
    tags.length > 12 ||
    tags.some(
      (s) =>
        typeof s !== 'string' ||
        !s.trim() ||
        s.length > 40 ||
        /[,\r\n]/.test(s) ||
        s.trim().startsWith('industrial-job:') ||
        s.trim() === '工控萃取待验证',
    )
  )
    throw new Error('构建模式、粒度或标签无效。')
  return { buildMode, granularity, tags: [...new Set(tags.map((t) => t.trim()))] }
}
function createKnowledgeRuntime({ directory, safeStorage, onProgress, models, jobs, adapter }, helpers) {
  const { rpc, readEntries, validId, PENDING, requireLocalEngine, runFixedPlugin, describeFile, libraryName } = helpers
  const views = libraryViews(rpc, readEntries, validId, PENDING)
  models ||= createEmbeddingService({ directory, safeStorage })
  jobs ||= createExtractionJobs({ directory: path.join(directory, 'jobs'), onProgress })
  const implementation = () => adapter || require('./industrialEmbeddingAdapter')
  async function config(options = {}) {
    const c = await models.getSettings()
    if (!c.profileId) throw new Error('请先在“模型与连接”选择内网 Embedding 或明确启用引擎默认服务。')
    const recipe = recipeOf(options)
    const suffix =
      recipe.granularity === 'Medium' && !recipe.tags.length
        ? ''
        : '-' + hash([recipe.granularity, recipe.tags]).slice(0, 16)
    return {
      configVersion: 'industrial-' + recipe.buildMode + '-v2' + suffix,
      providerFingerprint: c.profileId,
      recipe: {
        ...recipe,
        embeddingMode: c.mode || (c.profileId === ENGINE_PROFILE ? 'engine' : 'custom'),
        model: c.model || '引擎管理',
        dimension: c.mode === 'engine' ? undefined : c.dimension,
        revision: c.revision || '',
      },
    }
  }
  async function execute(client, id, group, notify = () => {}) {
    requireLocalEngine(client)
    let provider, generation, savedInventory
    async function owned(ctx) {
      const lib = await views.get(client, ctx.targetId, true)
      const m = metadata(lib)
      if (
        !m ||
        m.owner !== ctx.jobId ||
        lib.KnowledgeBaseName !== ctx.name ||
        m.profile !== group.providerFingerprint ||
        !lib.Tags?.includes('industrial-job:' + ctx.jobId)
      )
        throw Object.assign(new Error('临时库身份已变化。'), { needsRebuild: true })
      return { lib, m }
    }
    async function save(lib, m, publish = false) {
      const r = await rpc(client, 'UpdateKnowledgeBase', {
        KnowledgeBaseId: validId(lib.ID),
        KnowledgeBaseName: lib.KnowledgeBaseName,
        KnowledgeBaseDescription: JSON.stringify(m),
        Tags: [publish ? '工控资料' : PENDING, 'industrial-job:' + m.owner, ...(publish ? m.recipe?.tags || [] : [])],
      })
      if (!r.Ok) throw new Error('引擎未确认保存萃取清单。')
    }
    const validReceipt = (receipt, file, state) => {
      if (!receipt || receipt.sha256 !== file.sha256 || !receipt.knowledge?.length || !receipt.vectors?.length)
        return false
      return ['knowledge', 'vectors'].every((tab) => receipt[tab].every(([key, v]) => state.tables[tab].get(key) === v))
    }
    const hooks = {
      currentConfig: () => config(group.recipe),
      async ensureTarget(ctx) {
        try {
          if (group.providerFingerprint !== ENGINE_PROFILE) {
            provider = await models.openProvider(group.providerFingerprint)
            await provider.embed(['工控连接测试'])
            const chat = await models.openChat(client, rpc)
            generation = { baseUrl: chat.baseUrl || '', model: chat.model }
            provider = { ...provider, chat: chat.chat, chatModel: chat.model }
          }
          let lib
          if (ctx.targetId) lib = (await owned(ctx)).lib
          else {
            const existing = await rpc(client, 'GetKnowledgeBase', {
              Keyword: ctx.name,
              Pagination: { Page: 1, Limit: 100 },
            })
            lib = (existing.KnowledgeBases || []).find((x) => x.KnowledgeBaseName === ctx.name)
            if (lib && metadata(lib)?.owner !== ctx.jobId)
              throw Object.assign(new Error('同名库已存在。'), { jobCode: 'name_conflict' })
            if (!lib) {
              const data = {
                schema: SCHEMA,
                owner: ctx.jobId,
                profile: group.providerFingerprint,
                configVersion: group.configVersion,
                recipe: group.recipe,
                ...(provider
                  ? {
                      model: provider.model,
                      dimension: provider.dimension,
                      revision: provider.revision,
                      chatFingerprint: hash([generation.baseUrl, generation.model]),
                    }
                  : {}),
                sources: ctx.files.map(({ name, sha256, size }) => ({ name, sha256, size })),
                receipts: {},
                intent: null,
              }
              const result = await rpc(client, 'CreateKnowledgeBaseV2', {
                Name: ctx.name,
                Description: JSON.stringify(data),
                Tags: [PENDING, 'industrial-job:' + ctx.jobId],
                CreatedFromUI: true,
                IsDefault: false,
              })
              if (!result.IsSuccess || result.KnowledgeBase?.KnowledgeBaseName !== ctx.name)
                throw new Error(result.Message || '创建库失败。')
              lib = result.KnowledgeBase
            }
          }
          lib = (await owned({ ...ctx, targetId: validId(lib.ID) })).lib
          const m = metadata(lib)
          if (provider && m.chatFingerprint !== hash([generation.baseUrl, generation.model]))
            throw Object.assign(new Error('配置已变化。'), { needsRebuild: true })
          savedInventory = await views.inventory(client, lib)
          return validId(lib.ID)
        } catch (e) {
          if (e.needsRebuild) throw e
          throw classify(e)
        }
      },
      async verifyOne(ctx) {
        const { lib, m } = await owned(ctx)
        const snapshot = savedInventory || (await views.inventory(client, lib))
        if (m.receipts[ctx.file.index])
          return validReceipt(m.receipts[ctx.file.index], ctx.file, snapshot) ? 'verified' : 'unknown'
        if (!m.intent) return 'absent'
        if (m.intent.index !== ctx.file.index || m.intent.sha256 !== ctx.file.sha256) return 'unknown'
        // 有写入意图但无回执，只在库内容与写前基线相同时重试。
        const live = await views.inventory(client, lib)
        savedInventory = live
        return live.fingerprint === m.intent.before ? 'absent' : 'unknown'
      },
      async processOne(ctx) {
        const { lib, m } = await owned(ctx)
        if (!lib.Tags?.includes(PENDING)) throw new Error('拒绝写入已发布的库。')
        const before = savedInventory || (await views.inventory(client, lib))
        m.intent = { index: ctx.file.index, sha256: ctx.file.sha256, before: before.fingerprint }
        await save(lib, m)
        savedInventory = null
        try {
          notify(`正在处理 ${ctx.file.index + 1}/${ctx.files.length}：${ctx.file.name}`)
          let extraction
          if (provider) {
            extraction = await implementation().runIndustrialExtraction(
              client,
              {
                libraryId: ctx.targetId,
                libraryName: ctx.name,
                filePath: ctx.file.path,
                creationToken: ctx.jobId,
                buildMode: group.recipe.buildMode,
                granularity: group.recipe.granularity,
              },
              provider,
              (stage) => {
                if (['model_request', 'model_response', 'source_read', 'chunking'].includes(stage))
                  return ctx.progress('extracting', stage)
              },
            )
          } else {
            await runFixedPlugin(client, '构建知识库', {
              files: ctx.file.path,
              kbName: ctx.name,
              prompt: '保留文件、版次、页码、单位和引文，不补造缺失事实。',
              entrylen: '1000',
              concurrency: '2',
              chunksize: group.recipe.granularity,
              disableERM: String(group.recipe.buildMode === 'knowledge'),
            })
          }
          await ctx.progress('verifying', 'engine_readback')
          const after = await views.inventory(client, lib)
          const delta = (tab) => [...after.tables[tab]].filter(([k, v]) => before.tables[tab].get(k) !== v)
          const knowledge = delta('knowledge'),
            vectors = delta('vectors')
          if (!knowledge.length || !vectors.length) throw new Error('没有查回本文件新增或更新的知识及向量。')
          if ((await describeFile(ctx.file.path)).sha256 !== ctx.file.sha256) throw new Error('处理期间源文件已变更。')
          const stats = {
            knowledge: knowledge.length,
            vectors: vectors.length,
            entities: delta('entities').length,
            relations: delta('relations').length,
            ...(Number.isSafeInteger(extraction?.chunks) ? { chunks: extraction.chunks } : {}),
          }
          m.receipts[ctx.file.index] = { sha256: ctx.file.sha256, knowledge, vectors, stats }
          m.intent = null
          await save(lib, m)
          await ctx.measure(stats)
          savedInventory = after
        } catch (e) {
          throw classify(e)
        }
      },
      async finalize(ctx) {
        const { lib, m } = await owned(ctx)
        const state = await views.inventory(client, lib)
        if (m.intent || !ctx.files.every((f) => validReceipt(m.receipts[f.index], f, state)))
          throw Object.assign(new Error('文件回执不完整。'), { needsRebuild: true })
        if (!lib.Tags.includes(PENDING) && m.published) return
        m.published = true
        await save(lib, m, true)
        const final = await views.get(client, ctx.targetId)
        if (!metadata(final)?.published) throw new Error('发布结果未查回。')
        notify(
          `已查回 ${state.tables.knowledge.size} 条知识、${state.tables.entities.size} 个实体、${state.tables.vectors.size} 个向量。`,
        )
      },
    }
    const result = await jobs.run(id, group, hooks)
    if (result.status !== 'completed') throw new Error(result.lastError || '作业已暂停或中断，请到萃取历史查看。')
    return result
  }
  return {
    models,
    jobs,
    inspect: views.inspect,
    graph: views.graph,
    async begin(client, { name, paths, options }, notify) {
      requireLocalEngine(client)
      const group = await config(options)
      if (!Array.isArray(paths) || !paths.length || paths.length > 100) throw new Error('每次请选择 1 至 100 个文件。')
      // 在持久化任何选择之前限制可交给内置解析器的文件类型。
      const digests = new Set()
      for (const f of paths) {
        const source = await describeFile(f)
        if (digests.has(source.sha256)) throw new Error('同批文件内容重复。')
        digests.add(source.sha256)
      }
      const job = await jobs.create({ name: libraryName(name), paths, ...group })
      return execute(client, job.id, group, notify)
    },
    async retry(client, id) {
      const job = await jobs.get(id)
      return execute(client, id, await config(job.recipe))
    },
    ask(client, args) {
      return askKnowledge(args, {
        library: (id) => views.get(client, id),
        keyword: async (lib, term) => (await readEntries(client, String(lib.ID), term, 8)).entries,
        semantic: async (lib, q) => {
          const record = metadata(lib)
          const binding = record?.profile
          if (!binding || binding === ENGINE_PROFILE) return null
          // 外部导入的知识包不能替本机指定模型服务；没有本机作业绑定时仅查所选库原文。
          let owner
          try {
            owner = await jobs.get(record.owner)
          } catch {
            return null
          }
          if (
            !record.published ||
            owner.status !== 'completed' ||
            owner.name !== lib.KnowledgeBaseName ||
            !lib.Tags?.includes('industrial-job:' + record.owner)
          )
            return null
          const provider = await models.openProvider(binding)
          return implementation().searchIndustrialVectors(
            client,
            {
              libraryId: String(lib.ID),
              libraryName: lib.KnowledgeBaseName,
              creationToken: record.owner,
              query: q,
              limit: 5,
            },
            provider,
          )
        },
        chat: () => models.openChat(client, rpc),
      })
    },
  }
}
module.exports = { createKnowledgeRuntime }
