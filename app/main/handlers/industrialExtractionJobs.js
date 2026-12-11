const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')

const now = () => new Date().toISOString()
const fail = (code) => Object.assign(new Error(messages[code] || '萃取作业失败。'), { jobCode: code })
// 适配器只能传递下列分类，不保存异常原文、请求头、服务地址或堆栈。
const hookMessages = {
  embedding_config: '向量模型配置缺失或不兼容，请检查提供方、模型和接口设置。',
  embedding_timeout: '向量模型请求超时，请检查服务响应后再试。',
  embedding_auth: '向量模型鉴权失败，请核对凭据和模型访问权限。',
  embedding_dimension: '向量维度与目标知识库不一致，请核对模型或重建兼容的库。',
  embedding_unavailable: '向量模型服务不可用，请检查服务状态。',
  chat_unavailable: '对话模型服务不可用，文档内容萃取未能完成。',
  chat_timeout: '对话模型请求超时，文档内容萃取未完成。请在原生模型设置中测试当前主模型后重试。',
  chat_auth: '对话模型服务返回鉴权或访问权限错误，请核对原生聊天模型的凭据和权限。',
  chat_stream_interrupted: '生成模型的流式回包中断，本次没有取得完整萃取结果。服务端可能已经计费。',
  chat_rate_limited: '生成服务返回 HTTP 429，未取得萃取结果；请核对原生模型路由的额度或限流情况。',
  chat_provider_denied: '原生路由中的模型不向当前客户端提供服务；请检查主模型与备选项，不需重填向量密钥。',
  engine_version: '工控索引适配当前支持 Yak 1.4.9-beta10；请核对引擎版本，未切换向量服务。',
  source_format: '资料无法读取或没有完整可核对的正文，请核对格式、加密状态和原图质量。',
  generation_output: '生成模型未返回可逐字核对的原文或实体，请检查生成模型与输入资料。',
  name_conflict: '知识库名称与已有库冲突，请核对目标库名称。',
  engine_connection: '知识引擎连接中断或不可用，请检查本机引擎后重试。',
}
const recognizedHookCode = (error) =>
  typeof error?.jobCode === 'string' && Object.prototype.hasOwnProperty.call(hookMessages, error.jobCode)
    ? error.jobCode
    : null
const messages = {
  ...hookMessages,
  source_changed: '源文件内容或模型配置已变化，请显式重建。',
  source_unavailable: '源文件暂时不可读，请恢复原文件后重试。',
  uncertain: '无法证明临时库中的写入完整或完全不存在；请重建，原临时库仍隐藏。',
  lost: '已核验的文件或临时库不再完整，请重建。',
  verify_failed: '引擎暂时无法复核；可重试核对，不会直接重跑不确定的写入。',
  process_failed: '文件未完成，已核对没有写入；可重试。',
  prepare_failed: '未能确认本作业的临时知识库；可重试认领。',
  finalize_failed: '未确认最终发布；可重试核对本作业的发布结果。',
  config_unavailable: '暂时无法核对当前模型配置；不会继续处理或发布。',
  ledger_failed: '本地账本写入失败；请恢复目录可写后重试核对。',
}
const rebuildCodes = new Set(['source_changed', 'uncertain', 'lost'])
const sameName = (a, b) => a.normalize('NFC').trim().toLowerCase() === b.normalize('NFC').trim().toLowerCase()
const clone = (value) => JSON.parse(JSON.stringify(value))
const phases = {
  queued: '已排队',
  preparing: '正在认领或核对作业临时库',
  checking_source: '正在核对源文件',
  extracting: '开始处理当前文件',
  verifying: '开始从临时库核对文件结果',
  finalizing: '开始核对并发布完整知识库',
  finished: '已核验并发布',
}
const detailEvents = {
  source_read: '引擎已读取文件',
  model_request: '已发起模型请求',
  model_response: '已收到模型响应',
  request_retry: '适配器正在重试请求',
  engine_readback: '正在回查引擎条目',
  chunking: '正在分段整理资料',
}
function addEvent(j, message, at = now(), stage = j.stage, code = null) {
  if (!j.events) j.events = []
  const item = { at, stage, message }
  if (code && Object.prototype.hasOwnProperty.call(messages, code)) item.code = code
  if (j.currentFileIndex !== null) item.fileIndex = j.currentFileIndex
  j.events.push(item)
  if (j.events.length > 300) j.events.splice(0, j.events.length - 300)
}
function changedEvent(before, j) {
  if (j.status !== before.status) {
    if (j.errorCode) return messages[j.errorCode]
    return {
      running: '作业开始或恢复执行',
      paused: '作业已暂停；保留已核验文件',
      interrupted: '应用上次退出时作业尚未结束',
      completed: '全部文件已核验，知识库已发布',
    }[j.status]
  }
  if (j.cancelRequested && !before.cancelRequested) return '已请求暂停；当前文件核对结束后停止'
  if (j.currentFileIndex !== null && before.files[j.currentFileIndex]?.status !== j.files[j.currentFileIndex].status) {
    const status = j.files[j.currentFileIndex].status
    if (status === 'verified') return '文件已从引擎核验，检查点已保存'
    if (status === 'pending') return '引擎已确认此文件没有写入'
  }
  if (j.stage !== before.stage || j.currentFileIndex !== before.currentFileIndex) return phases[j.stage]
}

function config(input) {
  const version = String(input?.configVersion ?? 'industrial-full-v2')
  const fingerprint = String(input?.providerFingerprint || '')
    .replace(/^sha256:/i, '')
    .toLowerCase()
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(version) || !/^[a-f0-9]{64}$/.test(fingerprint)) {
    throw new Error('萃取配置需要稳定的版本号和非密钥的 SHA-256 提供方指纹。')
  }
  return { configVersion: version, providerFingerprint: fingerprint }
}

async function describe(filename, index) {
  if (typeof filename !== 'string' || !path.isAbsolute(filename)) throw new Error('请选择本地文件。')
  const full = path.resolve(filename)
  let size = 0
  const hash = createHash('sha256')
  try {
    if (!(await fsp.stat(full)).isFile()) throw new Error()
    for await (const chunk of fs.createReadStream(full)) {
      hash.update(chunk)
      size += chunk.length
    }
  } catch {
    throw fail('source_unavailable')
  }
  return {
    index,
    path: full,
    name: path.basename(full),
    size,
    sha256: hash.digest('hex'),
    status: 'pending',
    verifiedAt: null,
  }
}

function publicJob(j) {
  const errorCode =
    typeof j.errorCode === 'string' && Object.prototype.hasOwnProperty.call(messages, j.errorCode) ? j.errorCode : null
  const causeCode =
    typeof j.causeCode === 'string' && Object.prototype.hasOwnProperty.call(hookMessages, j.causeCode)
      ? j.causeCode
      : null
  return {
    id: j.id,
    name: j.name,
    configVersion: j.configVersion,
    status: j.status,
    stage: j.stage,
    createdAt: j.createdAt,
    updatedAt: j.updatedAt,
    errorCode,
    causeCode,
    lastError: errorCode
      ? (causeCode && causeCode !== errorCode ? messages[causeCode] + ' ' : '') + messages[errorCode]
      : '',
    cancelRequested: j.cancelRequested,
    currentFileIndex: j.currentFileIndex,
    verifiedFiles: j.files.filter((f) => f.status === 'verified').length,
    totalFiles: j.files.length,
    files: j.files.map(({ index, name, size, status, verifiedAt, stats }) => ({
      index,
      name,
      size,
      status,
      verifiedAt,
      ...(stats ? { stats: clone(stats) } : {}),
    })),
    events: clone(j.events || []),
  }
}

async function writeManifest(dir, payload) {
  const temp = path.join(dir, '.manifest-' + randomUUID() + '.tmp')
  const out = await fsp.open(temp, 'wx', 0o600)
  try {
    try {
      await out.writeFile(JSON.stringify(payload), 'utf8')
      await out.sync()
    } finally {
      await out.close()
    }
    await fsp.rename(temp, path.join(dir, 'manifest.json'))
    if (process.platform !== 'win32') {
      const parent = await fsp.open(dir, 'r')
      try {
        await parent.sync()
      } finally {
        await parent.close()
      }
    }
  } finally {
    await fsp.unlink(temp).catch(() => {})
  }
}

// 进程持有目录租约；失效 PID 才可接管。恢复锁有异常时宁愿停止，不竞争删除他人租约。
async function lease(dir) {
  const file = path.join(dir, '.owner.json'),
    guard = path.join(dir, '.recovering'),
    token = randomUUID()
  async function claim() {
    const h = await fsp.open(file, 'wx', 0o600)
    try {
      await h.writeFile(JSON.stringify({ pid: process.pid, token }))
      await h.sync()
    } finally {
      await h.close()
    }
  }
  const occupied = () => new Error('作业目录正由其他实例使用，或租约需要核对。')
  try {
    await claim()
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    let lock
    try {
      lock = await fsp.open(guard, 'wx', 0o600)
    } catch {
      throw occupied()
    }
    try {
      let owner
      try {
        owner = JSON.parse(await fsp.readFile(file, 'utf8'))
      } catch (e) {
        if (e.code !== 'ENOENT') throw occupied()
      }
      if (owner) {
        if (!Number.isInteger(owner.pid) || owner.pid < 1 || typeof owner.token !== 'string') throw occupied()
        try {
          process.kill(owner.pid, 0)
          throw occupied()
        } catch (e) {
          if (e.code !== 'ESRCH') throw occupied()
        }
        await fsp.unlink(file)
      }
      try {
        await claim()
      } catch {
        throw occupied()
      }
    } finally {
      await lock.close()
      await fsp.unlink(guard).catch(() => {})
    }
  }
  const release = () => {
    try {
      if (JSON.parse(fs.readFileSync(file, 'utf8')).token === token) fs.unlinkSync(file)
    } catch {}
  }
  process.once('exit', release)
  return () => {
    process.removeListener('exit', release)
    release()
  }
}

function createExtractionJobs({ directory, onProgress }) {
  if (!path.isAbsolute(directory)) throw new Error('请为萃取作业指定独立绝对目录。')
  const dir = path.resolve(directory),
    active = new Map()
  let init,
    state,
    release,
    closed = false,
    queue = Promise.resolve()
  const notify = (j) => {
    if (onProgress) {
      try {
        Promise.resolve(onProgress(publicJob(j))).catch(() => {})
      } catch {}
    }
  }
  function initialize() {
    if (closed) return Promise.reject(new Error('作业账本已关闭。'))
    if (!init)
      init = (async () => {
        await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
        release = await lease(dir)
        try {
          let data
          try {
            data = JSON.parse(await fsp.readFile(path.join(dir, 'manifest.json'), 'utf8'))
          } catch (e) {
            if (e.code !== 'ENOENT') throw e
            data = { version: 1, jobs: [] }
          }
          if (data.version !== 1 || !Array.isArray(data.jobs))
            throw new Error('作业清单版本或格式不兼容；未覆盖原文件。')
          const names = new Set(),
            ids = new Set()
          const valid = data.jobs.every((j) => {
            if (
              !j ||
              typeof j.id !== 'string' ||
              ids.has(j.id) ||
              typeof j.name !== 'string' ||
              !j.name.trim() ||
              ![
                'queued',
                'running',
                'interrupted',
                'paused',
                'failed',
                'needs_rebuild',
                'completed',
                'superseded',
              ].includes(j.status) ||
              !Object.prototype.hasOwnProperty.call(phases, j.stage) ||
              !Array.isArray(j.files) ||
              !j.files.length ||
              !/^[a-f0-9]{64}$/.test(j.providerFingerprint) ||
              !j.files.every(
                (f, i) =>
                  f &&
                  f.index === i &&
                  typeof f.path === 'string' &&
                  path.isAbsolute(f.path) &&
                  path.basename(f.path) === f.name &&
                  /^[a-f0-9]{64}$/.test(f.sha256) &&
                  ['pending', 'in_flight', 'verified'].includes(f.status),
              )
            )
              return false
            if (j.files.some((f) => f.status !== 'pending') && !j.targetId) return false
            if (j.status === 'completed' && (!j.targetId || j.files.some((f) => f.status !== 'verified'))) return false
            ids.add(j.id)
            if (j.status !== 'superseded') {
              const key = j.name.normalize('NFC').trim().toLowerCase()
              if (names.has(key)) return false
              names.add(key)
            }
            return true
          })
          if (!valid) throw new Error('作业清单检查点损坏；未重放任何萃取。')
          for (const j of data.jobs)
            if (j.status === 'running') {
              j.status = 'interrupted'
              j.cancelRequested = false
              j.updatedAt = now()
              addEvent(j, '上次进程中断；等待核对临时库后恢复', j.updatedAt)
            }
          await writeManifest(dir, data)
          state = data
        } catch (e) {
          release()
          throw e
        }
      })()
    return init
  }
  function serialized(action) {
    const op = queue.then(async () => {
      await initialize()
      return action()
    })
    queue = op.catch(() => {})
    return op
  }
  const find = (data, id) => {
    const j = data.jobs.find((j) => j.id === id)
    if (!j) throw new Error('萃取作业不存在。')
    return j
  }
  function change(id, edit) {
    return serialized(async () => {
      const before = find(state, id),
        data = clone(state),
        j = find(data, id)
      edit(j)
      j.updatedAt = now()
      const message = changedEvent(before, j)
      if (message)
        addEvent(
          j,
          message,
          j.updatedAt,
          j.stage,
          j.errorCode && message === messages[j.errorCode] ? j.errorCode : null,
        )
      await writeManifest(dir, data)
      state = data
      notify(j)
      return clone(j)
    })
  }
  const getInternal = (id) => serialized(() => clone(find(state, id)))
  async function insert(spec, id) {
    const previous = id ? await getInternal(id) : null
    const group = config(spec)
    const name = String(spec.name ?? previous?.name ?? '').trim()
    if (!name || name.length > 128 || /[\r\n\u0000]/.test(name)) throw new Error('知识库名称无效。')
    const paths = spec.paths ?? previous?.files.map((f) => f.path)
    if (!Array.isArray(paths) || !paths.length || paths.length > 256) throw new Error('请选择 1 至 256 个来源文件。')
    const files = []
    for (const p of paths) files.push(await describe(p, files.length))
    const canonical = (p) => (process.platform === 'win32' ? p.toLowerCase() : p)
    if (new Set(files.map((f) => canonical(f.path))).size !== files.length) throw new Error('同一来源文件不能重复。')
    return serialized(async () => {
      const data = clone(state)
      const old = data.jobs.find((j) => j.status !== 'superseded' && sameName(j.name, name))
      if (id) {
        if (!old || old.id !== id || active.has(id) || old.status === 'running' || old.status === 'completed') {
          throw new Error('只允许重建同名、已停止且未发布的作业。')
        }
        old.status = 'superseded'
        old.updatedAt = now()
        addEvent(old, '已显式重建；旧临时库不发布', old.updatedAt)
      } else if (old) {
        const same =
          old.configVersion === group.configVersion &&
          old.providerFingerprint === group.providerFingerprint &&
          old.files.length === files.length &&
          files.every((f, i) => canonical(old.files[i].path) === canonical(f.path) && old.files[i].sha256 === f.sha256)
        if (!same) throw new Error('同名作业的来源或配置不同；请显式重建未发布作业，或另取库名。')
        return publicJob(old)
      }
      const stamp = now()
      const recipe = spec.recipe
      const j = {
        ...group,
        ...(recipe
          ? {
              recipe: {
                buildMode: recipe.buildMode,
                granularity: recipe.granularity,
                tags: recipe.tags,
                embeddingMode: recipe.embeddingMode,
                model: recipe.model,
                dimension: recipe.dimension,
                revision: recipe.revision,
              },
            }
          : {}),
        id: randomUUID(),
        name,
        files,
        createdAt: stamp,
        updatedAt: stamp,
        status: 'queued',
        stage: 'queued',
        currentFileIndex: null,
        cancelRequested: false,
        errorCode: null,
        targetId: null,
      }
      addEvent(j, '来源摘要已登记，等待开始', stamp)
      data.jobs.push(j)
      await writeManifest(dir, data)
      state = data
      if (id) notify(old)
      notify(j)
      return publicJob(j)
    })
  }
  const snapshot = (id) => getInternal(id).then(publicJob)
  async function cancel(id) {
    const j = await change(id, (j) => {
      if (
        j.status === 'running' ||
        (active.has(id) && ['queued', 'failed', 'interrupted', 'paused'].includes(j.status))
      ) {
        if (j.stage === 'finalizing') throw new Error('正在完成发布，不能取消此提交。')
        j.cancelRequested = true
      } else if (['queued', 'failed', 'interrupted', 'paused'].includes(j.status)) {
        j.cancelRequested = false
        j.status = 'paused'
      }
    })
    return publicJob(j)
  }
  async function execute(id, group, hooks) {
    for (const method of ['ensureTarget', 'processOne', 'verifyOne', 'finalize'])
      if (typeof hooks?.[method] !== 'function') throw new Error('萃取适配器缺少 ' + method)
    let j = await getInternal(id)
    if (j.status === 'completed') {
      if (j.providerFingerprint !== group.providerFingerprint || j.configVersion !== group.configVersion)
        throw new Error('已发布作业的配置不同，请使用新版本库名。')
      for (const f of j.files)
        if ((await describe(f.path, f.index)).sha256 !== f.sha256)
          throw new Error('已发布作业的来源已变化，请使用新版本库名。')
      return publicJob(j)
    }
    if (['superseded', 'needs_rebuild'].includes(j.status)) return publicJob(j)
    const stop = async (code) => {
      const failed = await change(id, (j) => {
        j.status = rebuildCodes.has(code) ? 'needs_rebuild' : 'failed'
        j.errorCode = code
        if (Object.prototype.hasOwnProperty.call(hookMessages, code)) j.causeCode = code
        j.cancelRequested = false
      })
      return publicJob(failed)
    }
    if (j.providerFingerprint !== group.providerFingerprint || j.configVersion !== group.configVersion)
      return stop('source_changed')
    const mark = async (stage, index = null, edit = () => {}) => {
      j = await change(id, (x) => {
        x.stage = stage
        x.currentFileIndex = index
        edit(x)
      })
    }
    const rememberHookError = async (error) => {
      const code = recognizedHookCode(error)
      if (code)
        j = await change(id, (x) => {
          x.causeCode = code
          addEvent(x, messages[code], now(), x.stage, code)
        })
      return code
    }
    const pause = async () => {
      if (!(await getInternal(id)).cancelRequested) return false
      j = await change(id, (x) => {
        x.status = 'paused'
        x.currentFileIndex = null
        x.cancelRequested = false
      })
      return true
    }
    const confirmSource = async (f) => {
      const current = await describe(f.path, f.index)
      if (current.sha256 !== f.sha256) throw fail('source_changed')
    }
    const checkConfig = async () => {
      if (!hooks.currentConfig) return
      let actual
      try {
        actual = config(await hooks.currentConfig())
      } catch {
        throw fail('config_unavailable')
      }
      if (actual.configVersion !== group.configVersion || actual.providerFingerprint !== group.providerFingerprint)
        throw fail('source_changed')
    }
    const ctx = (index, recovery = false) => ({
      jobId: id,
      name: j.name,
      targetId: j.targetId,
      configVersion: j.configVersion,
      ...(j.recipe ? { recipe: clone(j.recipe) } : {}),
      file: index == null ? undefined : clone(j.files[index]),
      files: clone(j.files),
      recovery,
      measure: async (values) => {
        if (index == null || !values) return
        const stats = Object.fromEntries(
          ['chunks', 'knowledge', 'entities', 'vectors', 'relations']
            .filter((k) => Number.isSafeInteger(values[k]) && values[k] >= 0)
            .map((k) => [k, values[k]]),
        )
        if (!Object.keys(stats).length) return
        await change(id, (x) => {
          if (x.status === 'running' && x.currentFileIndex === index && x.files[index].status === 'in_flight')
            x.files[index].stats = stats
        })
      },
      progress: (stage, code) => {
        if (
          index == null ||
          !['extracting', 'verifying'].includes(stage) ||
          (code && !Object.prototype.hasOwnProperty.call(detailEvents, code))
        )
          return
        const p = change(id, (x) => {
          if (x.status === 'running' && x.currentFileIndex === index && x.files[index].status === 'in_flight') {
            addEvent(x, code ? detailEvents[code] : phases[stage], now(), stage)
          }
        })
        p.catch(() => {})
        return p.then(
          () => undefined,
          () => undefined,
        )
      },
    })
    const verify = async (i, recovery) => {
      try {
        const v = await hooks.verifyOne(ctx(i, recovery))
        return ['verified', 'absent', 'unknown'].includes(v) ? v : 'unknown'
      } catch (e) {
        throw fail(e?.needsRebuild ? 'uncertain' : 'verify_failed')
      }
    }
    try {
      j = await change(id, (x) => {
        x.status = 'running'
        x.errorCode = null
        if (!x.files.some((f) => f.status === 'in_flight')) x.causeCode = null
      })
      if (await pause()) return publicJob(j)
      await checkConfig()
      for (const f of j.files) {
        await confirmSource(f)
        if (await pause()) return publicJob(j)
      }
      // 已写入发布意图时，只重试幂等发布，不再创建或寻找另一个临时库。
      const finalizing = j.stage === 'finalizing' && j.targetId && j.files.every((f) => f.status === 'verified')
      if (!finalizing) {
        await mark('preparing')
        let target
        try {
          target = await hooks.ensureTarget(ctx(null))
        } catch (e) {
          if (e?.needsRebuild) await rememberHookError(e)
          throw fail(e?.needsRebuild ? 'lost' : recognizedHookCode(e) || 'prepare_failed')
        }
        if (typeof target !== 'string' || !target.trim() || (j.targetId && target !== j.targetId)) throw fail('lost')
        await mark('checking_source', null, (x) => {
          x.targetId = target
        })
        for (let i = 0; i < j.files.length; i++) {
          if (await pause()) return publicJob(j)
          await mark('checking_source', i)
          await confirmSource(j.files[i])
          await checkConfig()
          if (await pause()) return publicJob(j)
          if (j.files[i].status === 'verified') {
            if ((await verify(i, true)) !== 'verified') throw fail('lost')
            continue
          }
          if (j.files[i].status === 'in_flight') {
            await mark('verifying', i)
            const v = await verify(i, true)
            if (v === 'unknown') throw fail('uncertain')
            if (v === 'verified') {
              await mark('verifying', i, (x) => {
                x.files[i].status = 'verified'
                x.files[i].verifiedAt = now()
                x.causeCode = null
              })
              continue
            }
          }
          await mark('extracting', i, (x) => {
            x.files[i].status = 'in_flight'
            x.causeCode = null
          })
          let requestFailed = false
          let reason = null
          try {
            await hooks.processOne(ctx(i))
          } catch (e) {
            requestFailed = true
            reason = await rememberHookError(e)
          }
          await mark('verifying', i)
          await confirmSource(j.files[i])
          await checkConfig()
          const v = await verify(i, requestFailed)
          if (v === 'unknown') throw fail('uncertain')
          if (v === 'absent') {
            await mark('verifying', i, (x) => {
              x.files[i].status = 'pending'
            })
            throw fail(reason || 'process_failed')
          }
          await mark('verifying', i, (x) => {
            x.files[i].status = 'verified'
            x.files[i].verifiedAt = now()
            x.causeCode = null
          })
        }
      }
      for (const f of j.files) await confirmSource(f)
      await checkConfig()
      j = await change(id, (x) => {
        x.currentFileIndex = null
        if (x.cancelRequested) {
          x.status = 'paused'
          x.cancelRequested = false
        } else {
          x.stage = 'finalizing'
        }
      })
      if (j.status === 'paused') return publicJob(j)
      try {
        await hooks.finalize(ctx(null))
      } catch (e) {
        if (e?.needsRebuild) await rememberHookError(e)
        throw fail(e?.needsRebuild ? 'lost' : recognizedHookCode(e) || 'finalize_failed')
      }
      await mark('finished', null, (x) => {
        x.status = 'completed'
        x.causeCode = null
        x.cancelRequested = false
      })
      return publicJob(j)
    } catch (e) {
      const code = Object.prototype.hasOwnProperty.call(messages, e?.jobCode) ? e.jobCode : 'ledger_failed'
      try {
        return await stop(code)
      } catch {
        throw fail('ledger_failed')
      }
    }
  }
  function run(id, requested, hooks) {
    const group = config(requested),
      key = JSON.stringify(group)
    if (active.has(id)) {
      const current = active.get(id)
      if (current.key !== key) return Promise.reject(new Error('当前作业已按其他配置运行。'))
      return current.promise
    }
    const promise = execute(id, group, hooks).finally(() => active.delete(id))
    active.set(id, { key, promise })
    return promise
  }
  async function close() {
    if (active.size) throw new Error('作业仍在运行。')
    await queue
    closed = true
    release?.()
  }
  return {
    create: (spec) => insert(spec),
    rebuild: (id, spec) => insert(spec, id),
    run,
    cancel,
    get: snapshot,
    list: () => serialized(() => state.jobs.map(publicJob).reverse()),
    close,
  }
}
module.exports = { createExtractionJobs }
