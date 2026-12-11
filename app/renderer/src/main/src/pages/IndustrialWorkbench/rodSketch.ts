export function readVector(data: string) {
  if (!data.startsWith('data:image/svg+xml;base64,') || data.length > 5_600_000)
    throw new Error('请使用已核对的本工序静态 SVG。')
  const bytes = Uint8Array.from(atob(data.slice(data.indexOf(',') + 1)), (c) => c.charCodeAt(0))
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const doc = new DOMParser().parseFromString(xml, 'image/svg+xml')
  const svg = doc.documentElement
  if (
    doc.doctype ||
    /<\?xml-stylesheet\b/i.test(xml) ||
    doc.querySelector('parsererror') ||
    svg.localName !== 'svg' ||
    svg.namespaceURI !== 'http://www.w3.org/2000/svg' ||
    !svg.querySelector('path,line,polyline,polygon,rect,circle,ellipse')
  )
    throw new Error('需要包含实际矢量图元的 SVG，不能用位图包装。')
  const allowed = new Set(
    'svg g defs symbol use marker clipPath pattern path rect line polyline polygon circle ellipse text tspan title desc style'.split(
      ' ',
    ),
  )
  const unsafeStyle = (s: string) => /@import|@font-face|expression\s*\(|url\(\s*(?!#[\w.-]+\s*\))/i.test(s)
  for (const el of Array.from(doc.querySelectorAll('*'))) {
    if (
      el.namespaceURI !== svg.namespaceURI ||
      !allowed.has(el.localName) ||
      (el.localName === 'style' && unsafeStyle(el.textContent || ''))
    )
      throw new Error('工序图只接受自包含静态矢量图元。')
    for (const attr of Array.from(el.attributes))
      if (
        /^on/i.test(attr.localName) ||
        (attr.localName === 'href' && !/^#[\w.-]+$/.test(attr.value)) ||
        unsafeStyle(attr.value)
      )
        throw new Error('工序图不能依赖外部资源或动态内容。')
  }
  return bytes
}

export async function previewVector(data: string) {
  readVector(data)
  const img = new Image()
  img.src = data
  await img.decode()
  if (!img.naturalWidth || !img.naturalHeight) throw new Error('工序图没有可用的尺寸。')
  const scale = Math.min(1600 / img.naturalWidth, 900 / img.naturalHeight)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('未能创建同源打印预览。')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(img, 0, 0, canvas.width, canvas.height)
  return { png: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height }
}
