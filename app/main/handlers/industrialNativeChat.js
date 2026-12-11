const { createHash } = require('node:crypto')
const { requestNativeModel } = require('./nativeModelSettingsRpc')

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
reply, err = ai.IntelligentChat(string(rows[len(rows)-1]["content"]), withMessages)
if err != nil {
    detail = str.ToLower(string(err))
    if re.Match("deadline exceeded|i/o timeout|timed out", detail) {
        yakit.Info("INDUSTRIAL_CHAT_FAILURE:timeout")
    } else if re.Match("(http[/0-9.]*|status( code)?)[ :=]+(401|403)([^0-9]|$)", detail) {
        yakit.Info("INDUSTRIAL_CHAT_FAILURE:auth")
    }
    die("工控模型请求失败")
}
yakit.Info("INDUSTRIAL_CHAT_REPLY:%s", reply)`
const prefix = 'INDUSTRIAL_CHAT_REPLY:'
const failures = {
  chat_unavailable: 'Memfit 引擎未返回有效回答，请在原生模型设置中测试当前配置。',
  chat_timeout: '原生聊天请求超时，请单独测试当前聊天模型。',
  chat_auth: '聊天服务返回鉴权或访问权限错误，请核对原生模型设置。',
}
const chatFailure = (jobCode) => Object.assign(new Error(failures[jobCode]), { jobCode })

function ask(client, messages) {
  if (
    !Array.isArray(messages) ||
    !messages.length ||
    messages.some((m) => !m || !['user', 'system', 'assistant'].includes(m.role) || typeof m.content !== 'string')
  )
    throw new Error('工控生成消息格式无效。')
  const value = JSON.stringify(messages)
  if (Buffer.byteLength(value) > 1024 * 1024) throw new Error('输入过长，请缩短问题或切片。')
  const stream = client.DebugPlugin({
    PluginType: 'yak',
    Code: program,
    ExecParams: [{ Key: 'messages', Value: value }],
  })
  return new Promise((resolve, reject) => {
    let reply, failure
    stream.on('data', (frame) => {
      if (!frame.IsMessage) return
      try {
        const m = JSON.parse(Buffer.from(frame.Message).toString('utf8'))
        if (m.type !== 'log' || m.content?.level !== 'info' || typeof m.content.data !== 'string') return
        const text = m.content.data
        if (text === 'INDUSTRIAL_CHAT_FAILURE:timeout') failure = 'chat_timeout'
        else if (text === 'INDUSTRIAL_CHAT_FAILURE:auth') failure = 'chat_auth'
        else if (text.startsWith(prefix)) reply = text.slice(prefix.length).trim()
      } catch {}
    })
    stream.once('error', (error) =>
      reject(chatFailure(failure || (error?.code === 4 ? 'chat_timeout' : 'chat_unavailable'))),
    )
    stream.once('end', () => {
      if (!failure && reply && reply.length <= 131072) resolve(reply)
      else reject(chatFailure(failure || 'chat_unavailable'))
    })
  })
}

async function nativeSelection(client, rpc) {
  const read = async (method) => {
    try {
      return await rpc(client, method, {})
    } catch (error) {
      throw chatFailure(error?.code === 4 ? 'chat_timeout' : 'chat_unavailable')
    }
  }
  const config = await read('GetAIGlobalConfig')
  const pool = [
    ...(config.IntelligentModels || []),
    ...(config.SingleModelMode || config.DisableFallback ? [] : config.LightweightModels || []),
  ]
  let providers
  for (const m of pool) {
    if (m.Provider?.Type || !m.ProviderId || String(m.ProviderId) === '0') continue
    providers ||= (await read('ListAIProviders')).Providers || []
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

async function openNativeChat(client, rpc = requestNativeModel) {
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
