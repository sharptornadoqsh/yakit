// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import moduleUnderTest from '../handlers/industrialExtractionJobs'

const { createExtractionJobs } = moduleUnderTest
const require = createRequire(import.meta.url)
const moduleFile = require.resolve('../handlers/industrialExtractionJobs.js')
const cfg = { configVersion: 'industrial-full-v2', providerFingerprint: 'a'.repeat(64) }
let dir, base, sources, jobs, events, spec
const init = (onProgress = (v) => events.push(v)) => createExtractionJobs({ directory: dir, onProgress })
const hooks = () => {
  const verified = new Set()
  return {
    ensureTarget: vi.fn(async ({ jobId, targetId }) => targetId || jobId + '-target'),
    processOne: vi.fn(async ({ targetId, file }) => verified.add(targetId + file.sha256)),
    verifyOne: vi.fn(async ({ targetId, file }) => (verified.has(targetId + file.sha256) ? 'verified' : 'absent')),
    finalize: vi.fn(async () => {}),
    verified,
  }
}
beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'industrial-ledger-'))
  dir = path.join(base, 'private-jobs')
  sources = ['技术甲.txt', '技术乙.txt'].map((n, i) => {
    const p = path.join(base, n)
    writeFileSync(p, '仅作断点核验的夹具 ' + i)
    return p
  })
  events = []
  jobs = init()
  spec = { ...cfg, name: '独立知识库', paths: sources }
})
afterEach(async () => {
  await jobs.close()
  rmSync(base, { recursive: true, force: true })
})

describe('工业萃取持久作业账本', () => {
  it.each([
    ['embedding_config', '配置缺失'],
    ['embedding_timeout', '请求超时'],
    ['embedding_auth', '鉴权失败'],
    ['embedding_dimension', '维度'],
    ['embedding_unavailable', '向量模型服务不可用'],
    ['chat_unavailable', '对话模型服务不可用'],
    ['chat_timeout', '对话模型请求超时'],
    ['chat_auth', '对话模型服务返回鉴权或访问权限错误'],
    ['chat_stream_interrupted', '流式回包中断'],
    ['chat_rate_limited', 'HTTP 429'],
    ['chat_provider_denied', '不向当前客户端提供服务'],
    ['name_conflict', '名称与已有库冲突'],
    ['engine_connection', '知识引擎连接'],
  ])('认领阶段的固定错误 %s 持久化为中文原因，异常正文不落盘', async (code, label) => {
    const { id } = await jobs.create(spec),
      h = hooks()
    h.ensureTarget = async () => {
      throw Object.assign(new Error('Bearer FAKE_PRIVATE_KEY，故障原文'), { jobCode: code })
    }
    const failed = await jobs.run(id, cfg, h)
    expect(failed).toMatchObject({ status: 'failed', errorCode: code, causeCode: code })
    expect(failed.lastError).toContain(label)
    expect(failed.events.at(-1)).toMatchObject({ code, stage: 'preparing' })
    const raw = readFileSync(path.join(dir, 'manifest.json'), 'utf8')
    expect(raw).not.toContain('FAKE_PRIVATE_KEY')
    expect(raw).not.toContain('故障原文')
    await jobs.close()
    jobs = init()
    expect((await jobs.get(id)).lastError).toBe(failed.lastError)
  })

  it('文件处理失败且副作用未知：先保存固定失败原因，再提示必须重建', async () => {
    const { id } = await jobs.create(spec),
      h = hooks()
    h.processOne = async () => {
      throw Object.assign(new Error('FAKE_SECRET'), { jobCode: 'embedding_auth' })
    }
    h.verifyOne = async () => 'unknown'
    const result = await jobs.run(id, cfg, h)
    expect(result).toMatchObject({
      status: 'needs_rebuild',
      errorCode: 'uncertain',
      causeCode: 'embedding_auth',
      verifiedFiles: 0,
    })
    expect(result.lastError).toMatch(/鉴权失败.*重建/)
    expect(result.events.filter((e) => e.code).map((e) => e.code)).toEqual(['embedding_auth', 'uncertain'])
    expect(result.events.find((e) => e.code === 'embedding_auth')).toMatchObject({ stage: 'extracting', fileIndex: 0 })
    expect(h.finalize).not.toHaveBeenCalled()
  })
  it('确证未写入可重试；最终提交回执的引擎连接错误不丢失', async () => {
    const { id } = await jobs.create({ ...spec, paths: [sources[0]] }),
      h = hooks(),
      processFile = h.processOne
    h.processOne = async () => {
      throw Object.assign(new Error('hidden'), { jobCode: 'embedding_dimension' })
    }
    let result = await jobs.run(id, cfg, h)
    expect(result).toMatchObject({
      status: 'failed',
      errorCode: 'embedding_dimension',
      causeCode: 'embedding_dimension',
    })
    expect(result.files[0].status).toBe('pending')
    h.processOne = processFile
    h.finalize = async () => {
      throw Object.assign(new Error('hidden'), { jobCode: 'engine_connection' })
    }
    result = await jobs.run(id, cfg, h)
    expect(result).toMatchObject({
      status: 'failed',
      stage: 'finalizing',
      errorCode: 'engine_connection',
      causeCode: 'engine_connection',
    })
    expect(result.lastError).not.toContain('维度')
    expect(result.events.at(-1)?.code).toBe('engine_connection')
  })
  it('非白名单分类不得透传到 UI/历史记录', async () => {
    const { id } = await jobs.create(spec),
      h = hooks()
    h.ensureTarget = async () => {
      throw Object.assign(new Error('hidden-body'), { jobCode: 'secret-string-from-response' })
    }
    const result = await jobs.run(id, cfg, h)
    expect(result).toMatchObject({ errorCode: 'prepare_failed', causeCode: null })
    expect(JSON.stringify(result)).not.toContain('secret-string-from-response')
    expect(readFileSync(path.join(dir, 'manifest.json'), 'utf8')).not.toContain('hidden-body')
  })
  it('排队发出的暂停胜过刚启动但尚未触碰引擎的请求', async () => {
    const { id } = await jobs.create(spec),
      h = hooks()
    const running = jobs.run(id, cfg, h)
    await jobs.cancel(id)
    expect((await running).status).toBe('paused')
    expect(h.ensureTarget).not.toHaveBeenCalled()
  })
  it('引擎运行中更换模型则不混合处理后续文件，也不发布半成品', async () => {
    const { id } = await jobs.create(spec),
      h = hooks()
    let current = cfg
    h.currentConfig = async () => current
    h.processOne = vi.fn(async () => {
      current = { ...cfg, providerFingerprint: 'b'.repeat(64) }
    })
    expect(await jobs.run(id, cfg, h)).toMatchObject({ status: 'needs_rebuild', verifiedFiles: 0 })
    expect(h.processOne).toHaveBeenCalledTimes(1)
    expect(h.verifyOne).not.toHaveBeenCalled()
    expect(h.finalize).not.toHaveBeenCalled()
  })
  it('暂时无法核验时只重试读回，不重新运行结果未知的引擎调用', async () => {
    const { id } = await jobs.create({ ...spec, paths: [sources[0]] }),
      h = hooks(),
      check = h.verifyOne
    let unavailable = true
    h.verifyOne = async (c) => {
      if (unavailable) {
        unavailable = false
        throw Error('临时断连')
      }
      return check(c)
    }
    const first = await jobs.run(id, cfg, h)
    expect(first.status).toBe('failed')
    expect(first.files[0].status).toBe('in_flight')
    expect((await jobs.run(id, cfg, h)).status).toBe('completed')
    expect(h.processOne).toHaveBeenCalledTimes(1)
  })
  it('同输入幂等，持久化准确阶段与核验检查点；不向界面暴露路径、散列或适配器原始消息', async () => {
    const created = await jobs.create({ ...spec, apiKey: 'FAKE_PRIVATE_KEY' })
    expect((await jobs.create(spec)).id).toBe(created.id)
    const h = hooks(),
      original = h.processOne
    h.processOne = async (ctx) => {
      await ctx.progress('extracting', 'model_request')
      await ctx.progress('extracting', 'Bearer FAKE_PRIVATE_KEY')
      await ctx.progress('extracting', 'model_response')
      return original(ctx)
    }
    const p = jobs.run(created.id, cfg, h)
    expect(jobs.run(created.id, cfg, h)).toBe(p)
    const done = await p
    expect(done).toMatchObject({
      status: 'completed',
      stage: 'finished',
      verifiedFiles: 2,
      totalFiles: 2,
    })
    expect(done.files.every((f) => f.status === 'verified' && f.verifiedAt)).toBe(true)
    expect((await jobs.run(done.id, cfg, h)).status).toBe('completed')
    expect(h.finalize).toHaveBeenCalledTimes(1)
    expect(original).toHaveBeenCalledTimes(2)
    const durable = readFileSync(path.join(dir, 'manifest.json'), 'utf8')
    expect(JSON.parse(durable).jobs[0].files[0].path).toBe(sources[0])
    expect(durable).not.toContain('FAKE_PRIVATE_KEY')
    for (const v of [base, 'FAKE_PRIVATE_KEY', cfg.providerFingerprint]) expect(JSON.stringify(events)).not.toContain(v)
    expect(done.events.some((e) => e.message === '已发起模型请求' && e.fileIndex === 0)).toBe(true)
    expect((await jobs.list())[0].events).toEqual(done.events)
  })

  it('失败仅重试已证实没有写入的文件，核验过的前序文件不会再处理', async () => {
    const { id } = await jobs.create(spec),
      h = hooks(),
      normal = h.processOne
    let fail = true
    h.processOne = vi.fn(async (ctx) => {
      if (ctx.file.index === 1 && fail) {
        fail = false
        throw Error('FAKE_TOKEN')
      }
      return normal(ctx)
    })
    const failed = await jobs.run(id, cfg, h)
    expect(failed).toMatchObject({ status: 'failed', verifiedFiles: 1 })
    expect(failed.lastError).not.toContain('FAKE_TOKEN')
    expect(h.finalize).not.toHaveBeenCalled()
    expect((await jobs.run(id, cfg, h)).status).toBe('completed')
    expect(h.processOne.mock.calls.map(([ctx]) => ctx.file.index)).toEqual([0, 1, 1])
    expect((await jobs.get(id)).events.some((e) => e.message.includes('没有写入'))).toBe(true)
  })

  it('进程在引擎写入后、记账前被强杀：重新打开标中断；验证已写结果后补记，不重写不重计', async () => {
    const { id } = await jobs.create({ ...spec, paths: [sources[0]] })
    await jobs.close()
    const committed = path.join(base, 'engine-receipt')
    const child = spawnSync(
      process.execPath,
      [
        '-e',
        `
      const fs=require('node:fs'),j=require(process.argv[1]).createExtractionJobs({directory:process.argv[2]})
      j.run(process.argv[3],JSON.parse(process.argv[4]),{
        ensureTarget:async()=> 'temp-one',
        processOne:async c=>{fs.writeFileSync(process.argv[5],c.file.sha256);process.kill(process.pid,'SIGKILL')},
        verifyOne:async()=> 'absent',finalize:async()=>{}
      }).catch(e=>{console.error(e.message);process.exit(10)})
    `,
        moduleFile,
        dir,
        id,
        JSON.stringify(cfg),
        committed,
      ],
      { timeout: 12000, windowsHide: true },
    )
    expect(child.status === 0).toBe(false)
    const saved = JSON.parse(readFileSync(path.join(dir, 'manifest.json'))).jobs[0]
    expect(saved.status).toBe('running')
    expect(saved.files[0].status).toBe('in_flight')
    jobs = init()
    const [interrupted] = await jobs.list()
    expect(interrupted.status).toBe('interrupted')
    expect(interrupted.events.at(-1).message).toContain('中断')
    const h = hooks()
    h.verifyOne = async (c) => (readFileSync(committed, 'utf8') === c.file.sha256 ? 'verified' : 'unknown')
    const result = await jobs.run(id, cfg, h)
    expect(result).toMatchObject({ status: 'completed', verifiedFiles: 1 })
    expect(h.processOne).not.toHaveBeenCalled()
    expect(h.finalize).toHaveBeenCalledTimes(1)
  })

  it('模糊的引擎写入不能重跑或发布；显式重建以新标识启动，不动旧临时库', async () => {
    const { id } = await jobs.create(spec),
      h = hooks()
    h.processOne = vi.fn(async () => {
      throw Error('网络中断')
    })
    h.verifyOne = async () => 'unknown'
    expect((await jobs.run(id, cfg, h)).status).toBe('needs_rebuild')
    expect((await jobs.run(id, cfg, h)).status).toBe('needs_rebuild')
    expect(h.processOne).toHaveBeenCalledTimes(1)
    expect(h.finalize).not.toHaveBeenCalled()
    const replacement = await jobs.rebuild(id, spec)
    expect(replacement.id).not.toBe(id)
    expect((await jobs.get(id)).status).toBe('superseded')
    expect((await jobs.run(replacement.id, cfg, hooks())).status).toBe('completed')
  })

  it('提供方指纹、任务版本或文件内容发生变化必须显式重建', async () => {
    let job = await jobs.create(spec),
      h = hooks()
    await expect(jobs.create({ ...spec, providerFingerprint: 'b'.repeat(64) })).rejects.toThrow('显式重建')
    expect((await jobs.run(job.id, { ...cfg, configVersion: 'next' }, h)).status).toBe('needs_rebuild')
    job = await jobs.rebuild(job.id, { ...spec })
    expect((await jobs.run(job.id, { ...cfg, providerFingerprint: 'b'.repeat(64) }, h)).status).toBe('needs_rebuild')
    job = await jobs.rebuild(job.id, spec)
    writeFileSync(sources[0], '修订内容')
    expect((await jobs.run(job.id, cfg, h)).status).toBe('needs_rebuild')
    expect(h.processOne).not.toHaveBeenCalled()
    await expect(jobs.create({ ...spec, providerFingerprint: 'RAW_API_KEY' })).rejects.toThrow('指纹')
  })

  it('文件边界暂停后恢复；运行中 list 不会错误标为中断，且同目录无法开启另一个持有者', async () => {
    const { id } = await jobs.create(spec),
      h = hooks(),
      original = h.processOne
    let started, resume
    const entered = new Promise((resolve) => {
        started = resolve
      }),
      stop = new Promise((resolve) => {
        resume = resolve
      })
    h.processOne = async (c) => {
      if (c.file.index === 0) {
        started()
        await stop
      }
      return original(c)
    }
    const working = jobs.run(id, cfg, h)
    await entered
    expect((await jobs.list())[0].status).toBe('running')
    const other = init()
    await expect(other.list()).rejects.toThrow('其他实例')
    await expect(jobs.rebuild(id, spec)).rejects.toThrow()
    expect((await jobs.cancel(id)).cancelRequested).toBe(true)
    resume()
    const paused = await working
    expect(paused).toMatchObject({ status: 'paused', verifiedFiles: 1 })
    expect(h.finalize).not.toHaveBeenCalled()
    expect((await jobs.run(id, cfg, h)).status).toBe('completed')
    expect(original.mock.calls.map(([ctx]) => ctx.file.index)).toEqual([0, 1])
  })

  it('发布应答丢失只恢复幂等提交，不能重新创建目标库或重萃文件', async () => {
    const { id } = await jobs.create(spec),
      h = hooks()
    let published = false
    h.finalize = vi.fn(async () => {
      if (!published) {
        published = true
        throw Error('回执丢失')
      }
    })
    expect(await jobs.run(id, cfg, h)).toMatchObject({ status: 'failed', stage: 'finalizing', verifiedFiles: 2 })
    expect((await jobs.run(id, cfg, h)).status).toBe('completed')
    expect(h.ensureTarget).toHaveBeenCalledTimes(1)
    expect(h.processOne).toHaveBeenCalledTimes(2)
    expect(h.finalize).toHaveBeenCalledTimes(2)
  })

  it('事件只保留最后 300 条；未知格式清单不静默覆盖', async () => {
    const { id } = await jobs.create(spec)
    await jobs.close()
    const manifest = path.join(dir, 'manifest.json'),
      data = JSON.parse(readFileSync(manifest, 'utf8'))
    data.jobs[0].events = Array.from({ length: 300 }, (_, i) => ({
      at: '2025-01-01T00:00:00.000Z',
      stage: 'queued',
      message: '原事件 ' + i,
    }))
    writeFileSync(manifest, JSON.stringify(data))
    jobs = init()
    const done = await jobs.run(id, cfg, hooks())
    expect(done.events.length).toBe(300)
    expect(done.events[0].message).not.toBe('原事件 0')
    await jobs.close()
    const unknown = '{"version":2,"jobs":[]}'
    writeFileSync(manifest, unknown)
    jobs = init()
    await expect(jobs.list()).rejects.toThrow('版本或格式')
    expect(readFileSync(manifest, 'utf8')).toBe(unknown)
  })
})
