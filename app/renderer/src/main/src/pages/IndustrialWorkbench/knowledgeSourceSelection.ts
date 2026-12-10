export interface KnowledgeSource {
  number: string
  group: string
  library: string
  filename: string
  category: string
  status: string
  chunks: number
  activeChunks: number
  approval: string
  relativePath: string
  sha256: string
}

export interface CatalogMatch {
  source: KnowledgeSource
  file?: File
  reasons: string[]
  notes: string[]
}

const columns = [
  '序号',
  '归属',
  '所属库',
  '文档名称',
  '分类',
  '文档状态',
  '分块数',
  '明确启用分块数',
  '工程批准记录',
  '原文件路径',
  'SHA256',
]

function pathKey(raw: string) {
  const value = raw.replace(/\\/g, '/').normalize('NFC')
  if ([...value].some((ch) => ch === ':' || ch.charCodeAt(0) < 32) || value.split('/').some((p) => !p || p === '.' || p === '..')) return ''
  return value
}

function count(value: string) {
  return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : -1
}

export async function parseKnowledgeIndex(text: string): Promise<KnowledgeSource[]> {
  // 目录仅作文本表读取，不执行表内公式。复用项目已有的解析器以支持 CSV 的引号、逗号和多行字段。
  const { read, utils } = await import('xlsx')
  const book = read(text.replace(/^\uFEFF/, ''), { type: 'string', FS: ',', raw: true, cellFormula: false })
  const sheet = book.Sheets[book.SheetNames[0]]
  if (!sheet) throw new Error('资料目录为空。')
  const rows = utils.sheet_to_json<string[]>(sheet, { header: 1, defval: '', blankrows: false, raw: false })
  const header = rows.shift()?.map((s) => String(s).trim()) || []
  for (const key of columns) {
    if (header.filter((s) => s === key).length !== 1) throw new Error('目录缺列或列名重复：' + key)
  }
  return rows.map((row) => {
    const val = (key: string) => String(row[header.indexOf(key)] ?? '').trim()
    return {
      number: val('序号'),
      group: val('归属'),
      library: val('所属库'),
      filename: val('文档名称'),
      category: val('分类'),
      status: val('文档状态'),
      chunks: count(val('分块数')),
      activeChunks: count(val('明确启用分块数')),
      approval: val('工程批准记录') || '未记录',
      relativePath: val('原文件路径'),
      sha256: val('SHA256').toLowerCase(),
    }
  })
}

export function matchKnowledgeFiles(
  sources: KnowledgeSource[],
  files: File[],
  directorySelected = true,
): CatalogMatch[] {
  const filesByKey = new Map<string, File[]>()
  const names = new Set(files.map((f) => f.name.normalize('NFC').toLowerCase()))
  const indexed = new Map<string, number>()
  const indexedNames = new Map<string, number>()
  for (const file of files) {
    const relative = pathKey(file.webkitRelativePath || '')
    const cut = relative.indexOf('/')
    if (cut < 0) continue
    const key = relative.slice(cut + 1)
    filesByKey.set(key, [...(filesByKey.get(key) ?? []), file])
  }
  for (const source of sources) {
    const key = pathKey(source.relativePath).toLowerCase()
    const name = source.filename.normalize('NFC').toLowerCase()
    indexed.set(key, (indexed.get(key) ?? 0) + 1)
    indexedNames.set(name, (indexedNames.get(name) ?? 0) + 1)
  }
  return sources.map((source) => {
    const key = pathKey(source.relativePath)
    const name = source.filename.normalize('NFC')
    const reasons: string[] = [],
      notes: string[] = []
    if (source.group !== '现用库') reasons.push('归档或非现用库')
    if (source.status !== '启用') reasons.push('停用或未启用')
    if (source.activeChunks <= 0) reasons.push('没有明确启用的分块')
    if (source.chunks < 0 || source.activeChunks < 0 || source.activeChunks > source.chunks)
      reasons.push('分块计数无效')
    if (source.activeChunks > 0 && source.activeChunks < source.chunks) reasons.push('仅部分分块启用，不整文件导入')
    if (!key || key.split('/').at(-1) !== name || !key.startsWith('01_现用知识库/'))
      reasons.push('原件路径与文档或现用目录不匹配')
    if (!/^[0-9a-f]{64}$/.test(source.sha256)) reasons.push('缺少有效 SHA-256')
    if ((indexed.get(key.toLowerCase()) ?? 0) > 1) reasons.push('目录重复声明同一路径')
    if ((indexedNames.get(name.toLowerCase()) ?? 0) > 1) notes.push('目录有同名文档，仅匹配指定相对路径')
    const matches = filesByKey.get(key) || []
    if (directorySelected && !matches.length) {
      reasons.push(names.has(name.toLowerCase()) ? '找到同名文件，但原件路径不匹配' : '所选目录缺少原件')
    }
    if (matches.length > 1) reasons.push('同路径匹配到多个文件')
    return { source, file: matches.length === 1 ? matches[0] : undefined, reasons, notes }
  })
}

export async function verifyKnowledgeFiles(rows: CatalogMatch[]) {
  if (!rows.length) throw new Error('请先选择要核验的候选资料。')
  const files: File[] = [],
    sources: KnowledgeSource[] = [],
    hashes = new Set<string>()
  for (const { source, file, reasons } of rows) {
    if (!file || reasons.length) throw new Error(source.filename + '：该原件不符合导入条件。')
    if (file.size > 128 * 1024 * 1024) throw new Error(source.filename + '：单个原件超过 128 MiB，请拆分后更新目录。')
    const bytes = await file.arrayBuffer()
    const signature = new Uint8Array(bytes, 0, Math.min(8, bytes.byteLength))
    if (
      /\.(xlsx|docx)$/i.test(source.filename) &&
      [208, 207, 17, 224, 161, 177, 26, 225].every((b, i) => signature[i] === b)
    ) {
      throw new Error(source.relativePath + '：不是明文 OOXML（可能为加密文件），请提供经核对的可读原件并更新目录。')
    }
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
      .map((value) => value.toString(16).padStart(2, '0'))
      .join('')
    if (hash !== source.sha256) throw new Error(source.relativePath + '：SHA-256 与目录不匹配。')
    if (hashes.has(hash)) throw new Error(source.relativePath + '：与本批其他所选原件内容相同，请仅保留一份。')
    hashes.add(hash)
    files.push(file)
    sources.push(source)
  }
  return { files, sources }
}
