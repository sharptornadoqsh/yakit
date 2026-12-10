// 可选的离线集成检查：使用指定的现有引擎、独立临时库与合成数据，不构建应用。
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const net = require('node:net')
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { spawn } = require('node:child_process')
const grpc = require('@grpc/grpc-js'),
  loader = require('@grpc/proto-loader')
const { createEngineGrpcClient } = require('../../app/main/handlers/utils/engineGrpcClient')
const { createKnowledgeRuntime } = require('../../app/main/handlers/industrialKnowledgeRuntime')
const { knowledgeService, runtimePorts } = require('../../app/main/handlers/industrialKnowledge')
const listen = (s) =>
  new Promise((resolve, reject) => {
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => resolve(s.address().port))
  })
const close = (s) => new Promise((resolve) => s.close(resolve))
const sentence = (i) => `合成试件${i}采用合成材料${i}。`

async function main() {
  const executable = process.env.INDUSTRIAL_TEST_ENGINE
  if (!executable || !path.isAbsolute(executable)) throw Error('请设置本机测试引擎的绝对路径 INDUSTRIAL_TEST_ENGINE。')
  await fs.access(executable)
  const root = path.resolve(__dirname, '../..')
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'industrial-full-test-'))
  const report = { synthetic: true, calls: { embed: 0, extract: { 甲: 0, 乙: 0 }, answer: 0 } }
  let failSecond = true,
    child,
    client,
    api
  const server = http.createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST')
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks))
      let result
      if (req.url === '/v1/embeddings') {
        assert.equal(body.model, 'fixture-vectors')
        report.calls.embed++
        result = {
          model: body.model,
          data: body.input.map((t, i) => ({
            index: i,
            embedding: t.includes('乙') ? [0.02, 1, 0.3, 0.1] : [1, 0.02, 0.3, 0.1],
          })),
        }
      } else {
        assert.equal(req.url, '/v1/chat/completions')
        assert.equal(body.model, 'fixture-chat')
        const data = JSON.parse(body.messages.at(-1).content)
        if (Array.isArray(data.evidence)) {
          report.calls.answer++
          result = { items: [{ answer: '请以引用的合成测试条款为准。', source: 1, quote: data.evidence[0].text }] }
        } else {
          const n = data.text.includes('乙') ? '乙' : '甲'
          assert(data.text.includes(sentence(n)))
          report.calls.extract[n]++
          if (n === '乙' && failSecond) {
            res.writeHead(503)
            res.end()
            return
          }
          result = {
            entries: [
              {
                title: '合成试件' + n,
                quote: sentence(n),
                entities: [
                  { name: '试件' + n, type: '部件' },
                  { name: '材料' + n, type: '材料' },
                ],
                relations: [{ from: '试件' + n, to: '材料' + n, type: '采用' }],
              },
            ],
          }
        }
        if (body.stream) {
          const chunk = {
            model: body.model,
            choices: [{ index: 0, delta: { role: 'assistant', content: JSON.stringify(result) }, finish_reason: null }],
          }
          res
            .writeHead(200, { 'Content-Type': 'text/event-stream' })
            .end(
              'data: ' +
                JSON.stringify(chunk) +
                '\n\ndata: ' +
                JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) +
                '\n\ndata: [DONE]\n\n',
            )
          return
        }
        result = { choices: [{ message: { content: JSON.stringify(result) } }] }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
    } catch (e) {
      res.writeHead(400).end()
      console.error('合成服务请求不符：', e.message)
    }
  })
  try {
    const baseUrl = 'http://127.0.0.1:' + (await listen(server)) + '/v1'
    const alloc = net.createServer()
    const port = await listen(alloc)
    await close(alloc)
    const secret = randomBytes(32).toString('hex')
    const deny = 'http://127.0.0.1:9'
    const dir = path.join(temp, 'engine')
    await fs.mkdir(dir)
    child = spawn(
      executable,
      [
        'grpc',
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--frontend',
        'memfit',
        '--local-password',
        secret,
        '--disable-reverse-server',
        '--disable-browser-extension-bridge',
      ],
      {
        cwd: dir,
        windowsHide: true,
        stdio: 'ignore',
        env: {
          ...Object.fromEntries(
            ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'ComSpec']
              .filter((k) => process.env[k])
              .map((k) => [k, process.env[k]]),
          ),
          TEMP: dir,
          TMP: dir,
          MEMFITAI_HOME: dir,
          HOME: dir,
          USERPROFILE: dir,
          APPDATA: dir,
          LOCALAPPDATA: dir,
          YAKIT_HOME: dir,
          YAK_DEFAULT_PROFILE_DATABASE_NAME: 'test-profile.db',
          YAK_DEFAULT_PROJECT_DATABASE_NAME: 'test-project.db',
          HTTP_PROXY: deny,
          HTTPS_PROXY: deny,
          ALL_PROXY: deny,
          NO_PROXY: 'localhost,127.0.0.1',
        },
      },
    )
    const proto = loader.loadSync(path.join(root, 'app/protos/grpc.proto'), {
      keepCase: true,
      longs: String,
      enums: String,
      defaults: true,
      oneofs: true,
    })
    client = createEngineGrpcClient(grpc.loadPackageDefinition(proto).ypb.Yak, {
      defaultYakGRPCAddr: '127.0.0.1:' + port,
      password: secret,
    })
    await new Promise((ok, no) => client.waitForReady(Date.now() + 60000, (e) => (e ? no(e) : ok())))
    const originalDebug = client.DebugPlugin.bind(client)
    client.DebugPlugin = (request, ...rest) => {
      const stream = originalDebug(request, ...rest)
      stream.on('error', (e) => {
        let line = String(e.details || e.message)
        for (const p of request.ExecParams || []) if (p.Key === 'ticket') line = line.replaceAll(p.Value, '[已省略]')
        console.error('隔离合成引擎诊断：' + line.slice(-1400))
      })
      return stream
    }
    const actual = require('../../app/main/handlers/industrialEmbeddingAdapter')
    const open = () =>
      createKnowledgeRuntime(
        {
          directory: path.join(temp, 'client'),
          adapter: {
            ...actual,
            async runIndustrialExtraction(...args) {
              try {
                return await actual.runIndustrialExtraction(...args)
              } catch (e) {
                console.error('合成文件适配器：' + e.message)
                throw e
              }
            },
          },
        },
        runtimePorts,
      )
    api = open()
    const profile = await api.models.setSettings({
      mode: 'custom',
      model: 'fixture-vectors',
      dimension: 4,
      baseUrl,
      revision: 'test-1',
    })
    await runtimePorts.rpc(client, 'SetAIGlobalConfig', {
      Enabled: true,
      SingleModelMode: true,
      DisableFallback: true,
      RetryForever: false,
      IntelligentModels: [
        {
          ModelName: 'fixture-chat',
          Provider: {
            Type: 'openai',
            APIType: 'chat_completions',
            NoHttps: true,
            BaseURL: baseUrl,
            EnableEndpoint: true,
            Endpoint: baseUrl + '/chat/completions',
            APIKey: 'local-test-only',
          },
        },
      ],
    })
    const files = ['甲', '乙'].map((n) => path.join(temp, n + '.md'))
    await Promise.all(files.map((p, i) => fs.writeFile(p, sentence(i ? '乙' : '甲'))))
    assert.deepEqual(await api.models.probe(), { model: 'fixture-vectors', dimension: 4 })
    const name = '完整萃取隔离演示'
    await assert.rejects(api.begin(client, { name, paths: files }))
    const [half] = await api.jobs.list()
    if (half.verifiedFiles !== 1 || !['failed', 'needs_rebuild'].includes(half.status))
      throw Error('预期保留首个检查点，实际：' + JSON.stringify(half))
    assert(!(await knowledgeService.listLibraries(client)).some((l) => l.name === name))
    await api.jobs.close()
    failSecond = false
    api = open()
    const rebuild = half.status === 'needs_rebuild'
    let publishedName = name
    let completed
    if (rebuild) {
      assert.equal(half.errorCode, 'uncertain')
      assert.equal(half.causeCode, 'chat_unavailable')
      await assert.rejects(api.retry(client, half.id))
      const unchanged = await api.jobs.get(half.id)
      assert.equal(unchanged.status, 'needs_rebuild')
      assert.equal(unchanged.verifiedFiles, 1)
      assert(!(await knowledgeService.listLibraries(client)).some((l) => l.name === name))
      publishedName = name + '-重新核验'
      completed = await api.begin(client, { name: publishedName, paths: files })
    } else {
      completed = await api.retry(client, half.id)
    }
    assert.equal(completed.status, 'completed')
    assert.equal(completed.verifiedFiles, 2)
    const library = (await knowledgeService.listLibraries(client)).find((l) => l.name === publishedName)
    assert(library)
    const facets = {}
    for (const tab of ['entities', 'knowledge', 'vectors'])
      facets[tab] = (await api.inspect(client, library.id, tab)).total
    assert(facets.entities >= 4 && facets.knowledge === 2 && facets.vectors >= 2)
    assert.equal(report.calls.extract.甲, rebuild ? 2 : 1)
    assert(report.calls.extract.乙 >= 2)
    const before = report.calls.embed
    const answer = await api.ask(client, { ids: [library.id], question: '试件甲采用什么材料？', useModel: true })
    assert(report.calls.embed > before)
    assert.equal(answer.mode, 'answer')
    assert(answer.answer.includes('[1]'))
    assert(answer.sources.every((s) => s.libraryId === library.id && [sentence('甲'), sentence('乙')].includes(s.text)))
    Object.assign(report, {
      initial: half.status,
      recovery: rebuild ? '单独重建，保留原检查点' : '原任务续跑',
      resumed: completed.status,
      verifiedFiles: completed.verifiedFiles,
      facets,
      model: profile.model,
      dimension: profile.dimension,
      answerMode: answer.mode,
      sourceCount: answer.sources.length,
    })
    if (process.env.INDUSTRIAL_TEST_REPORT)
      await fs.writeFile(process.env.INDUSTRIAL_TEST_REPORT, JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report))
  } finally {
    if (api) await api.jobs.close().catch(() => {})
    if (client) client.close()
    if (child && child.exitCode === null) {
      const done = new Promise((ok) => child.once('exit', ok))
      child.kill()
      await Promise.race([done, new Promise((ok) => setTimeout(ok, 2000))])
    }
    if (server.listening) await close(server)
    if (process.env.INDUSTRIAL_KEEP_TEST_HOME === '1') console.log('隔离目录：' + temp)
    else await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })
  }
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
