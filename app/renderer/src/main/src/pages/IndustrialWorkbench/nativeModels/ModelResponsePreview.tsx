import type { ComponentProps } from 'react'
import type { NewHTTPPacketEditor as Original } from '@/utils/editors'

export const providerExample = ''
export function YakScriptModelFields() {
  return <p role="alert">工控场景使用推理服务。请选择 API 厂商，例如 OpenAI 兼容服务。</p>
}

// 配置测试只读文本，无需载入通用报文编辑器及其工具菜单。
export function NewHTTPPacketEditor({ originValue, title, extra, children }: ComponentProps<typeof Original>) {
  const text = typeof originValue === 'string' ? originValue : new TextDecoder().decode(originValue)
  return (
    <section>
      {title}
      {extra}
      {text ? (
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {text.replace(/^(authorization|proxy-authorization):[^\r\n]*/gim, '$1: •••')}
        </pre>
      ) : (
        children
      )}
    </section>
  )
}
