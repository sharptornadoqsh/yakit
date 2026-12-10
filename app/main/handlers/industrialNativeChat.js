const { createHash } = require('node:crypto')

// 消息只作为数据参数传入；路由、厂商协议和凭据由 Memfit 引擎处理。
const program = `rows = json.loads(cli.String("messages"))
messages = []
for row in rows {
    messages = append(messages, {"Role":string(row["role"]), "Content":string(row["content"])})
}
withMessages = func(cfg) {
    vm = js.New()
    err = vm.ExportTo(vm.ToValue({"RawMessages":messages}), cfg)
    if err != nil { die("消息结构无效") }
}
reply, err = ai.IntelligentChat(string(rows[len(rows)-1]["content"]), withMessages, ai.timeout(90))
if err != nil { die("工控模型请求失败") }
yakit.Info("INDUSTRIAL_CHAT_REPLY:%s", reply)`
const prefix = 'INDUSTRIAL_CHAT_REPLY:'

function ask(client, messages) {
  if (
    !Array.isArray(messages) ||
    !messages.length ||
    messages.some((m) => !m || !['user', 'system', 'assistant'].includes(m.role) || typeof m.content !== 'string')
  )
    throw new Error('工控生成消息格式无效。')
  const value = JSON.stringify(messages)
  if (Buffer.byteLength(value) > 1024 * 1024) throw new Error('输入过长，请缩短问题或切片。')
  const stream = client.DebugPlugin(
    {
      PluginType: 'yak',
      Code: program,
      ExecParams: [{ Key: 'messages', Value: value }],
    },
    { deadline: Date.now() + 100_000 },
  )
  return new Promise((resolve, reject) => {
    let reply
    const failed = () =>
      reject(
        Object.assign(new Error('Memfit 引擎未返回有效回答，请在原生模型设置中测试当前配置。'), {
          jobCode: 'chat_unavailable',
        }),
      )
    stream.on('data', (frame) => {
      if (!frame.IsMessage) return
      try {
        const m = JSON.parse(Buffer.from(frame.Message).toString('utf8'))
        if (
          m.type === 'log' &&
          m.content?.level === 'info' &&
          typeof m.content.data === 'string' &&
          m.content.data.startsWith(prefix)
        ) {
          reply = m.content.data.slice(prefix.length).trim()
        }
      } catch {}
    })
    stream.once('error', failed)
    stream.once('end', () => (reply && reply.length <= 131072 ? resolve(reply) : failed()))
  })
}

async function nativeSelection(client, rpc) {
  const config = await rpc(client, 'GetAIGlobalConfig', {})
  const pool = [
    ...(config.IntelligentModels || []),
    ...(config.SingleModelMode || config.DisableFallback ? [] : config.LightweightModels || []),
  ]
  let providers
  for (const m of pool) {
    if (m.Provider?.Type || !m.ProviderId || String(m.ProviderId) === '0') continue
    providers ||= (await rpc(client, 'ListAIProviders', {})).Providers || []
    m.Provider = providers.find((p) => String(p.Id) === String(m.ProviderId))?.Config
    if (!m.Provider?.Type) throw new Error('引擎模型引用的服务不存在，请在原生设置中重新选择。')
  }
  const model = pool.find((m) => m.ModelName && !m.Provider?.Disabled)
  if (!model) throw new Error('没有可用的 Memfit 生成模型，请先在模型设置中添加或选择。')
  if (
    pool.some(
      (m) =>
        !m.Provider?.Disabled &&
        String(m.Provider?.Type || '')
          .trim()
          .toLowerCase() === 'yak-script',
    )
  )
    throw new Error('工控场景使用 API 或本地推理模型，请在模型设置中选择非脚本模型。')
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        config.RoutingPolicy,
        config.SingleModelMode,
        config.DisableFallback,
        pool.map((m) => [
          m.ProviderId,
          m.ModelName,
          m.Provider?.Type,
          m.Provider?.APIType,
          m.Provider?.BaseURL,
          m.Provider?.Domain,
          m.Provider?.EnableEndpoint,
          m.Provider?.Endpoint,
        ]),
      ]),
    )
    .digest('hex')
  return { model: model.ModelName, fingerprint }
}

async function openNativeChat(client, rpc) {
  const selected = await nativeSelection(client, rpc)
  return {
    ...selected,
    chat: async (messages) => {
      if ((await nativeSelection(client, rpc)).fingerprint !== selected.fingerprint)
        throw new Error('Memfit 模型配置已变化，请重新发起本次操作。')
      return ask(client, messages)
    },
  }
}

module.exports = { openNativeChat }
