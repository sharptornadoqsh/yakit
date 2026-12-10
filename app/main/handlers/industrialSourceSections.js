const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const AdmZip = require('adm-zip')
const { XMLParser } = require('fast-xml-parser')

const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false, trimValues: false })
const asArray = (value) => (value == null ? [] : Array.isArray(value) ? value : [value])
function descendants(node, tag, out = []) {
  if (!node || typeof node !== 'object') return out
  for (const [k, v] of Object.entries(node)) {
    if (k === tag) out.push(...asArray(v))
    else for (const item of asArray(v)) descendants(item, tag, out)
  }
  return out
}
function textRuns(node) {
  return descendants(node, 't')
    .map((v) => (typeof v === 'string' ? v : v?.['#text'] || ''))
    .join('')
}
function xmlReader(data) {
  const zip = new AdmZip(data)
  let total = 0
  return (name) => {
    const file = zip.getEntry(name)
    if (!file) return undefined
    if ((total += file.header.size) > 64 * 1024 * 1024) throw new Error('解压后的文档过大，请拆分。')
    const xml = file.getData().toString('utf8')
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('不支持含自定义实体的文档。')
    return parser.parse(xml)
  }
}
function officeSections(data, ext) {
  const xml = xmlReader(data)
  if (ext === '.docx') {
    return descendants(xml('word/document.xml'), 'p').map((p, i) => ({ location: '段 ' + (i + 1), text: textRuns(p) }))
  }
  const strings = descendants(xml('xl/sharedStrings.xml'), 'si').map(textRuns)
  const rels = new Map(descendants(xml('xl/_rels/workbook.xml.rels'), 'Relationship').map((r) => [r['@_Id'], r]))
  const sections = []
  for (const sheet of descendants(xml('xl/workbook.xml'), 'sheet')) {
    const rel = rels.get(sheet['@_id'])
    if (!rel || rel['@_TargetMode'] === 'External') throw new Error('工作簿页签指向了不支持的位置。')
    const target = String(rel['@_Target'] || '')
    const entry = path.posix.normalize(target.startsWith('/') ? target.slice(1) : path.posix.join('xl', target))
    if (!/^xl\/worksheets\/[^/]+\.xml$/.test(entry)) throw new Error('不支持该工作表路径。')
    let headers
    for (const row of descendants(xml(entry), 'row')) {
      const values = asArray(row.c)
        .map((cell) => {
          const col = /^([A-Z]+)\d+$/.exec(String(cell['@_r']))?.[1]
          if (!col) throw new Error('缺少单元格坐标。')
          const type = cell['@_t']
          if (cell.f !== undefined && cell.v === undefined)
            throw new Error('公式没有已保存的计算结果，请先核对并保存工作簿。')
          const v = type === 's' ? strings[Number(cell.v)] : type === 'inlineStr' ? textRuns(cell.is) : cell.v
          return [col, String(v ?? '')]
        })
        .filter(([, value]) => value.trim())
      if (!values.length) continue
      if (!headers) headers = new Map(values)
      const at = String(row['@_r'])
      sections.push({
        location: sheet['@_name'] + ' / 行 ' + at,
        text: values
          .map(([c, v]) => c + at + ' ' + (headers.get(c) === v ? '' : (headers.get(c) || c) + '：') + v)
          .join('；'),
      })
    }
  }
  return sections
}
async function readSourceSections(filePath, granularity = 'Medium') {
  const chunkLimit = { Fine: 2000, Medium: 4000, Coarse: 8000 }[granularity]
  if (!Number.isInteger(chunkLimit)) throw new Error('不支持所选切片粒度。')
  if (!path.isAbsolute(filePath)) throw new Error('请使用所选原件的绝对路径。')
  const stat = await fs.stat(filePath)
  if (!stat.isFile() || !stat.size || stat.size > 64 * 1024 * 1024) throw new Error('原件为空、过大或不是普通文件。')
  const ext = path.extname(filePath).toLowerCase()
  const data = await fs.readFile(filePath)
  let sections
  const paged = ['.pdf', '.png', '.jpg', '.jpeg'].includes(ext)
  if (paged) {
    sections = await require('./industrialPageText').readPageSections(filePath, ext)
  } else if (ext === '.docx' || ext === '.xlsx') {
    if (data.readUInt16LE(0) !== 0x4b50) throw new Error('需要可读的明文 OOXML 原件。')
    sections = officeSections(data, ext)
  } else if (['.txt', '.md', '.csv', '.json'].includes(ext)) {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
    if (text.includes('\0')) throw new Error('不支持二进制文本。')
    sections = text.split(/\r?\n/).map((line, i) => ({ location: '行 ' + (i + 1), text: line }))
  } else {
    throw new Error(
      '内网文本萃取支持 TXT、Markdown、CSV、JSON、DOCX 和 XLSX。图片及 PDF 请先在本地核对并转换为可引用文本；未调用在线识图服务。',
    )
  }
  const chunks = []
  let text = '',
    locations = []
  function flush() {
    if (text) {
      const location = locations.length > 1 ? locations[0] + ' 至 ' + locations.at(-1) : locations[0]
      const page = paged ? Number(/^第\s*(\d+)\s*页/.exec(locations[0])?.[1]) : 0
      chunks.push({ text, location, ...(page > 0 ? { page } : {}) })
    }
    text = ''
    locations = []
  }
  for (const section of sections) {
    if (paged) flush()
    if (!section.text.trim()) continue
    for (let i = 0; i < section.text.length; i += chunkLimit) {
      const slice = section.text.slice(i, i + chunkLimit)
      if (text.length + slice.length + 1 > chunkLimit) flush()
      text += (text ? '\n' : '') + slice
      locations.push(section.location)
    }
  }
  flush()
  if (!chunks.length) throw new Error('未找到可核对的正文。')
  return { name: path.basename(filePath), sha256: createHash('sha256').update(data).digest('hex'), chunks }
}
module.exports = { readSourceSections }
