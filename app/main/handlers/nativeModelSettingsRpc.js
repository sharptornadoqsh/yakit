// 普通版和工控版使用同一引擎调用契约；模型、代理、凭据和请求时限由原生服务处理。
const modelSettingMethods = Object.freeze([
  'GetAIGlobalConfig',
  'SetAIGlobalConfig',
  'GetAIThirdPartyAppConfigTemplate',
  'QueryAIProvider',
  'ListAiModel',
  'AIConfigHealthCheck',
  'ProbeReasoningEffort',
  'ProbeModelVision',
])

function requestNativeModel(client, method, params) {
  // ListAIProviders 供主进程读取旧配置的厂商引用，不是工控窗口可调用的方法。
  if (!modelSettingMethods.includes(method) && method !== 'ListAIProviders') throw new Error('该操作不属于模型设置。')
  return new Promise((resolve, reject) =>
    client[method](params, (error, result) => (error ? reject(error) : resolve(result))),
  )
}

module.exports = { modelSettingMethods, requestNativeModel }
