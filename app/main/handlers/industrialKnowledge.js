const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')

const PENDING = '工控萃取待验证'
const BUILD = '构建知识库'
const ENTRIES = '构建知识条目'
const PAGE_SIZE = 100
const docExtensions = new Set(['.txt', '.md', '.pdf', '.docx', '.xlsx', '.csv', '.json', '.png', '.jpg', '.jpeg'])
const pendingImportNames = new Set()

function rpc(client, method, params) {
  return new Promise((resolve, reject) =>
    client[method](params, { deadline: Date.now() + 30_000 }, (error, result) =>
      error ? reject(error) : resolve(result),
    ),
  )
}

function validId(raw) {
  const id = String(raw ?? '')
  if (!/^[1-9]\d*$/.test(id) || BigInt(id) > 9223372036854775807n) throw new Error('知识库标识无效。')
  return id
}

async function listLibraries(client) {
  const libraries = []
  const ids = new Set()
  for (let page = 1; ; page++) {
    const result = await rpc(client, 'GetKnowledgeBase', {
      Pagination: { Page: page, Limit: PAGE_SIZE, OrderBy: 'id', Order: 'asc' },
    })
    const rows = result.KnowledgeBases || []
    for (const item of rows) {
      const id = validId(item.ID)
      if (ids.has(id)) throw new Error('知识库列表已变化，请刷新。')
      ids.add(id)
      if (item.KnowledgeBaseName && !item.Tags?.includes(PENDING)) libraries.push({ id, name: item.KnowledgeBaseName })
    }
    if (!rows.length || ids.size >= Number(result.Total) || rows.length < PAGE_SIZE) break
  }
  return libraries
}

async function readEntries(client, id, keyword, limit, page = 1) {
  const result = await rpc(client, 'SearchKnowledgeBaseEntry', {
    KnowledgeBaseId: id,
    Keyword: keyword,
    Filter: { KnowledgeBaseId: id, Keyword: keyword },
    Pagination: { Page: page, Limit: limit, OrderBy: 'id', Order: 'desc' },
  })
  const rows = result.KnowledgeBaseEntries || []
  const entries = rows.flatMap((entry) => {
    if (String(entry.KnowledgeBaseId) !== id) throw new Error('检索返回了其他知识库的条目，已中止。')
    const key = entry.HiddenIndex || (entry.ID && String(entry.ID) !== '0' ? String(entry.ID) : '')
    const text = (entry.KnowledgeDetails || entry.Summary || '').trim()
    if (!key || !text) return []
    const page = Number(entry.SourcePage)
    return [
      {
        id: String(key),
        libraryId: id,
        title: entry.KnowledgeTitle || '',
        text,
        ...(Number.isInteger(page) && page > 0 ? { page } : {}),
      },
    ]
  })
  return { entries, total: Number(result.Total ?? rows.length), size: rows.length }
}

async function searchLibraryEntries(client, rawId, keyword) {
  const id = validId(rawId)
  if (typeof keyword !== 'string' || keyword.length > 512) throw new Error('请输入不超过 512 字的检索词。')
  const meta = await rpc(client, 'GetKnowledgeBase', { KnowledgeBaseId: id, Pagination: { Page: 1, Limit: 1 } })
  const library = meta.KnowledgeBases?.find((item) => String(item.ID) === id)
  if (!library || library.Tags?.includes(PENDING)) throw new Error('所选知识库不存在或萃取尚未验证。')
  const entries = []
  const seen = new Set()
  for (let page = 1; ; page++) {
    const batch = await readEntries(client, id, keyword.trim(), PAGE_SIZE, page)
    for (const entry of batch.entries) {
      if (seen.has(entry.id)) throw new Error('知识条目在检索期间发生了变化，请重新检索。')
      seen.add(entry.id)
      entries.push(entry)
    }
    if (batch.size < PAGE_SIZE || page * PAGE_SIZE >= batch.total) return entries
  }
}

function streamFailure(frame) {
  if (!frame.IsMessage) return
  let message
  try {
    message = JSON.parse(Buffer.from(frame.Message).toString('utf8'))
  } catch {
    return
  }
  const log = message?.content
  if (message?.type === 'error' || ['error', 'fatal', 'panic'].includes(String(log?.level).toLowerCase())) {
    return String(log?.data || message?.reason || '引擎报告萃取失败').slice(0, 500)
  }
  if (message?.type === 'log' && log?.level === 'feature-status-card-data') {
    try {
      const card = JSON.parse(log.data)
      if (typeof card.data === 'string' && card.data.includes('ERR:')) return card.data.slice(0, 500)
    } catch {}
  }
}

async function runFixedPlugin(client, fixedName, params) {
  if (![BUILD, ENTRIES].includes(fixedName)) throw new Error('未知的知识萃取步骤。')
  const plugin = await rpc(client, 'GetYakScriptByName', { Name: fixedName })
  if (plugin.ScriptName !== fixedName || plugin.Type !== 'yak' || !plugin.IsCorePlugin) {
    throw new Error(`当前引擎缺少内置插件「${fixedName}」。`)
  }
  const stream = client.DebugPlugin(
    {
      PluginName: fixedName,
      PluginType: 'yak',
      Code: '',
      ExecParams: Object.entries(params).map(([Key, Value]) => ({ Key, Value })),
    },
    { deadline: Date.now() + 30 * 60_000 },
  )
  await new Promise((resolve, reject) => {
    let failure
    stream.on('data', (frame) => {
      failure ||= streamFailure(frame)
    })
    stream.once('error', reject)
    stream.once('end', () => (failure ? reject(new Error(`${fixedName}：${failure}`)) : resolve()))
  })
}

async function describeFile(filename) {
  if (typeof filename !== 'string' || !path.isAbsolute(filename) || /[,\r\n]/.test(filename)) {
    throw new Error('请选择本地文件，文件路径不得含英文逗号或换行。')
  }
  const stat = await fs.promises.stat(filename)
  if (!stat.isFile() || !stat.size || !docExtensions.has(path.extname(filename).toLowerCase())) {
    throw new Error(`不支持的文件或空文件：${path.basename(filename)}`)
  }
  const digest = createHash('sha256')
  for await (const chunk of fs.createReadStream(filename)) digest.update(chunk)
  return { name: path.basename(filename), size: stat.size, sha256: digest.digest('hex') }
}

function libraryName(name) {
  name = typeof name === 'string' ? name.trim() : ''
  if (!name || name.length > 128 || /[\x00-\x1f]/.test(name)) throw new Error('请输入有效的知识库名称（最多 128 字）。')
  return name
}

function requireLocalEngine(client) {
  const target = client.getChannel().getTarget()
  if (!/^(?:unix:|unix-abstract:|(?:dns:\/{0,3}|ipv[46]:)?(?:localhost|127\.0\.0\.1|\[::1\]):\d+$)/i.test(target)) {
    throw new Error('本地文件操作需要本机引擎；远程连接仅支持查询已有知识库。')
  }
}

async function extractLibrary(client, { name, paths }, notify) {
  name = libraryName(name)
  if (!Array.isArray(paths) || !paths.length || paths.length > 100) throw new Error('每次请选择 1 至 100 个文件。')
  requireLocalEngine(client)
  const sources = []
  for (const file of paths) sources.push(await describeFile(file))
  if (new Set(sources.map(({ sha256 }) => sha256)).size !== sources.length)
    throw new Error('该批次包含内容重复的文件。')
  const description = JSON.stringify({ schema: 'industrial.sources.v1', sources })
  const result = await rpc(client, 'CreateKnowledgeBaseV2', {
    Name: name,
    Description: description,
    Tags: [PENDING],
    CreatedFromUI: true,
    IsDefault: false,
  })
  if (!result.IsSuccess || result.KnowledgeBase?.KnowledgeBaseName !== name)
    throw new Error(result.Message || '引擎未确认创建知识库。')
  const id = validId(result.KnowledgeBase.ID)
  try {
    const prompt = '保留原文条款、文件名、版次、页码、图号及字段单位；资料缺失时不要补写。'
    let count = 0
    for (const [index, file] of paths.entries()) {
      notify(`正在萃取 ${index + 1}/${paths.length}：${sources[index].name}`)
      await runFixedPlugin(client, BUILD, {
        files: file,
        kbName: name,
        prompt,
        entrylen: '1000',
        concurrency: '2',
        disableERM: 'false',
      })
      let readback = await readEntries(client, id, '', 5)
      // 某些旧引擎先生成实体，尚未建立可检索条目；仅在这种情况下追加实体条目阶段。
      if (!readback.entries.length && count === 0) {
        notify('尚未查到直接条目，正在核对实体知识条目。')
        await runFixedPlugin(client, ENTRIES, { kbName: name, query: prompt, entrylen: '1000', klimit: '300' })
        readback = await readEntries(client, id, '', 5)
      }
      if (!readback.entries.length || readback.total <= count)
        throw new Error(`文件未产生可查回的新条目：${sources[index].name}`)
      if ((await describeFile(file)).sha256 !== sources[index].sha256)
        throw new Error('源文件在萃取期间被修改，请重新导入。')
      count = readback.total
    }
    const updated = await rpc(client, 'UpdateKnowledgeBase', {
      KnowledgeBaseId: id,
      KnowledgeBaseName: name,
      KnowledgeBaseDescription: description,
      Tags: ['工控资料'],
    })
    if (!updated.Ok) throw new Error(updated.Reason || '知识库来源登记失败。')
    notify(`已从目标知识库查回条目，共 ${count} 条。`)
  } catch (error) {
    // 仅撤销本次由引擎明确确认新建的库；同名原有库在创建阶段即被拒绝。
    try {
      const removed = await rpc(client, 'DeleteKnowledgeBase', { KnowledgeBaseId: id })
      if (!removed.Ok) throw new Error(removed.Reason)
    } catch {
      throw new Error(`${error.message || error}；未完成的知识库「${name}」保留为待验证，请检查引擎。`)
    }
    throw error
  }
}

async function transferPackage(stream) {
  await new Promise((resolve, reject) => {
    let error
    stream.on('data', (progress) => {
      if (String(progress.MessageType).toLowerCase() === 'error')
        error ||= new Error(progress.Message || '知识包传输失败。')
    })
    stream.once('error', reject)
    stream.once('end', () => (error ? reject(error) : resolve()))
  })
}

function checkPackagePath(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.rag') {
    throw new Error('请选择本机的 .rag 知识库包。')
  }
}

async function importLibraryPackage(client, name, pickFile) {
  requireLocalEngine(client)
  const choice = await pickFile()
  if (choice.canceled) return { canceled: true }
  const file = choice.filePaths?.[0]
  checkPackagePath(file)
  const stat = await fs.promises.stat(file)
  if (!stat.isFile() || !stat.size) throw new Error('所选知识库包为空或不是文件。')
  const target = libraryName(name || path.basename(file, path.extname(file)))
  const canonical = (value) => value.trim().normalize('NFC').toLowerCase()
  const key = canonical(target)
  if (pendingImportNames.has(key)) throw new Error('同名知识库正在导入。')
  pendingImportNames.add(key)
  try {
    const before = await rpc(client, 'GetKnowledgeBaseNameList', {})
    if ((before.KnowledgeBaseNames || []).some((item) => canonical(item) === key))
      throw new Error('已存在同名知识库，请指定新名称。')
    await transferPackage(
      client.ImportKnowledgeBase(
        { NewKnowledgeBaseName: target, InputPath: file },
        { deadline: Date.now() + 30 * 60_000 },
      ),
    )
    const imported = (await listLibraries(client)).find((item) => item.name === target)
    if (!imported) throw new Error('引擎结束导入，但未查回新知识库。')
    return { canceled: false, ...imported }
  } finally {
    pendingImportNames.delete(key)
  }
}

async function exportLibraryPackage(client, rawId, pickFile) {
  requireLocalEngine(client)
  const id = validId(rawId)
  const library = (await listLibraries(client)).find((item) => item.id === id)
  if (!library) throw new Error('所选知识库不存在或未完成。')
  const choice = await pickFile(library.name)
  if (choice.canceled) return { canceled: true }
  const file = choice.filePath
  checkPackagePath(file)
  const temp = path.join(path.dirname(file), `.new-memfit-${randomUUID()}.rag`)
  try {
    await transferPackage(
      client.ExportKnowledgeBase({ KnowledgeBaseId: id, TargetPath: temp }, { deadline: Date.now() + 30 * 60_000 }),
    )
    if (!(await fs.promises.stat(temp)).size) throw new Error('引擎未写出有效的知识库包。')
    // 先验证临时输出，再独占创建用户选定的目标，避免传输中断或误选同名文件覆盖旧包。
    await fs.promises.copyFile(temp, file, fs.constants.COPYFILE_EXCL)
    return { canceled: false, fileName: path.basename(file) }
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('目标文件已存在，请选择新文件名。')
    throw error
  } finally {
    await fs.promises.rm(temp, { force: true })
  }
}

function register(win, getClient) {
  const { ipcMain, dialog, app, safeStorage } = require('electron')
  const { assertTrustedAppSender } = require('../security')
  const { isNewMemfit } = require('../desktopEdition')
  if (!isNewMemfit()) return
  const runtime = require('./industrialKnowledgeRuntime').createKnowledgeRuntime(
    {
      directory: path.join(app.getPath('userData'), 'industrial-knowledge'),
      safeStorage,
      onProgress(job) {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('industrial-job-changed', job)
      },
    },
    { rpc, readEntries, validId, PENDING, requireLocalEngine, runFixedPlugin, describeFile, libraryName },
  )
  const handleLocal = (channel, work) =>
    ipcMain.handle(channel, (event, params) => {
      assertTrustedAppSender(event, channel)
      if (event.sender !== win.webContents || (event.senderFrame && event.senderFrame !== event.sender.mainFrame)) {
        throw new Error('知识库操作只接受工控主窗口请求。')
      }
      return work(event, params)
    })
  const handle = (channel, work) => handleLocal(channel, (event, params) => work(event, getClient(), params))
  // 工作台自定义模型不依赖知识引擎；只有主动选用引擎配置时才获取客户端。
  const modelRpc = (resolveClient, method, params) => rpc(resolveClient(), method, params)
  handle('industrial-knowledge-list', (_, client) => listLibraries(client))
  handleLocal('industrial-model-embedding-get', () => runtime.models.getSettings())
  handleLocal('industrial-model-embedding-set', (_e, p) => runtime.models.setSettings(p))
  handleLocal('industrial-model-embedding-test', () => runtime.models.probe())
  handleLocal('industrial-model-chat-get', () => runtime.models.getChatSettings(getClient, modelRpc))
  handleLocal('industrial-model-chat-set', async (_e, p) => {
    await runtime.models.setChatSettings(p)
    return runtime.models.getChatSettings(getClient, modelRpc)
  })
  handleLocal('industrial-model-chat-test', async () => {
    const m = await runtime.models.openChat(getClient, modelRpc)
    await m.chat([{ role: 'user', content: '连接测试。请回复“就绪”。' }])
    return { model: m.model }
  })
  handle('industrial-jobs-list', () => runtime.jobs.list())
  handle('industrial-jobs-pause', (_e, _c, id) => runtime.jobs.cancel(id))
  handle('industrial-jobs-retry', (_e, c, id) => runtime.retry(c, id))
  handle('industrial-library-answer', (_e, c, p) => runtime.ask(c, p))
  handle('industrial-library-inspect', (_e, c, p) => runtime.inspect(c, p.id, p.tab, p.page, p.keyword))
  handle('industrial-library-graph', (_e, c, p) => runtime.graph(c, p.id, p.selectedIds, p.depth))
  const dependencyTools = require('./industrialKnowledgeDependencies').createDependencyTools(rpc)
  handle('industrial-dependencies-list', (_e, c) => dependencyTools.list(c))
  handle('industrial-dependencies-install', (_e, c, name) => {
    requireLocalEngine(c)
    return dependencyTools.install(c, name)
  })
  handle('industrial-local-embedding-start', (_e, c) => {
    requireLocalEngine(c)
    return dependencyTools.startLocalEmbedding(c)
  })
  const filters = [{ name: 'Memfit 知识库包', extensions: ['rag'] }]
  handle('industrial-library-import', (_, client, params) =>
    importLibraryPackage(client, params?.name, () =>
      dialog.showOpenDialog(win, { title: '导入知识库包', properties: ['openFile'], filters }),
    ),
  )
  handle('industrial-library-export', (_, client, params) =>
    exportLibraryPackage(client, params?.libraryId, (name) =>
      dialog.showSaveDialog(win, {
        title: '导出知识库包',
        defaultPath: `${name.replace(/[<>:"/\\|?*]/g, '_')}.rag`,
        filters,
      }),
    ),
  )
  handle('industrial-knowledge-search', (_, client, params) =>
    searchLibraryEntries(client, params.libraryId, params.keyword),
  )
  handle('industrial-knowledge-extract', (event, client, params) => {
    const id = params?.requestId
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new Error('萃取请求标识无效。')
    return runtime.begin(client, params, (message) => {
      if (!event.sender.isDestroyed()) event.sender.send('industrial-knowledge-progress', { requestId: id, message })
    })
  })
}

module.exports = register
module.exports.knowledgeService = {
  listLibraries,
  searchLibraryEntries,
  extractLibrary,
  importLibraryPackage,
  exportLibraryPackage,
}
module.exports.runtimePorts = {
  rpc,
  readEntries,
  validId,
  PENDING,
  requireLocalEngine,
  runFixedPlugin,
  describeFile,
  libraryName,
}
