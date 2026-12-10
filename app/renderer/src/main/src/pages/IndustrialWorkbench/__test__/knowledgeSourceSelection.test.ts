// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  matchKnowledgeFiles,
  parseKnowledgeIndex,
  verifyKnowledgeFiles,
  type KnowledgeSource,
} from '../knowledgeSourceSelection'

const header = '序号,归属,所属库,文档名称,分类,文档状态,分块数,明确启用分块数,工程批准记录,原文件路径,SHA256'
const filename = '试件,规程.md'
const relativePath = '01_现用知识库/规程/' + filename
const hash = createHash('sha256').update('合成文件').digest('hex')
const valid: KnowledgeSource = {
  number: '1',
  group: '现用库',
  library: '规范',
  filename,
  category: '工艺',
  status: '启用',
  chunks: 2,
  activeChunks: 2,
  approval: '未批准',
  relativePath,
  sha256: hash,
}
const folders: string[] = []
afterEach(async () => {
  while (folders.length) await rm(folders.pop()!, { recursive: true, force: true })
})

function syntheticFile(route: string, contents: string | Uint8Array = '合成文件') {
  const file = new File(
    [typeof contents === 'string' ? contents : Uint8Array.from(contents).buffer],
    route.split('/').at(-1)!,
  )
  Object.defineProperty(file, 'webkitRelativePath', { value: '测试资料包/' + route })
  return file
}

describe('按资料包目录筛选原件', () => {
  it('识别 UTF-8 BOM、带逗号路径及引号字段，不把未批准转换成批准', async () => {
    const csv =
      '\uFEFF' +
      header +
      '\r\n' +
      '1,现用库,规范,"试件,规程.md",工艺,启用,2,2,未批准,"01_现用知识库/规程/试件,规程.md",' +
      hash
    expect(await parseKnowledgeIndex(csv)).toEqual([valid])
    await expect(parseKnowledgeIndex(header.replace('SHA256', '序号'))).rejects.toThrow('列')
  })

  it('目录初筛不读取文件正文；归档、停用、零启用、部分启用及路径异常均排除', () => {
    const file = syntheticFile(relativePath)
    const open = vi.spyOn(file, 'arrayBuffer')
    const variants = [
      { group: '归档参考' },
      { status: '停用' },
      { activeChunks: 0 },
      { activeChunks: 1 },
      { activeChunks: 3 },
      { relativePath: '../' + filename },
      { relativePath: 'D:/01_现用知识库/' + filename },
      { sha256: 'bad' },
    ]
    for (const patch of variants) {
      const [row] = matchKnowledgeFiles([{ ...valid, ...patch }], [file])
      expect(row.reasons.length).toBeGreaterThan(0)
    }
    expect(open).not.toHaveBeenCalled()
  })

  it('文件重名只能按精确相对路径区分；缺件不能按 basename 替代，重复目录记录也不导入', () => {
    const otherPath = '01_现用知识库/旧号/' + filename
    const other = syntheticFile(otherPath)
    const [missing, hit] = matchKnowledgeFiles([valid, { ...valid, relativePath: otherPath }], [other])
    expect(missing.reasons.join(' ')).toContain('同名文件')
    expect(hit.file).toBe(other)
    expect(hit.notes.join(' ')).toContain('同名文档')
    expect(matchKnowledgeFiles([valid], [])[0].reasons).toContain('所选目录缺少原件')
    const duplicates = matchKnowledgeFiles([valid, valid], [syntheticFile(relativePath)])
    expect(duplicates.every((row) => row.reasons.includes('目录重复声明同一路径'))).toBe(true)
  })

  it('真实临时原件摘要一致才返回原 File 与来源，替换原件或选择内容重复均拒绝', async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'industrial-source-'))
    folders.push(tmp)
    await writeFile(path.join(tmp, '试件.md'), '合成文件', 'utf8')
    const file = syntheticFile(relativePath, await readFile(path.join(tmp, '试件.md')))
    const [hit] = matchKnowledgeFiles([valid], [file])
    const result = await verifyKnowledgeFiles([hit])
    expect(result.files[0]).toBe(file)
    expect(result.sources[0]).toEqual(valid)
    await expect(verifyKnowledgeFiles([{ ...hit, file: syntheticFile(relativePath, '不同内容') }])).rejects.toThrow(
      'SHA-256',
    )
    await expect(verifyKnowledgeFiles([hit, hit])).rejects.toThrow('内容相同')
    await expect(verifyKnowledgeFiles([])).rejects.toThrow('先选择')
  })

  it('扩展名为工作簿但实际是 OLE 容器时中止，不尝试解密', async () => {
    const name = '工时表.xlsx'
    const bytes = Uint8Array.from([208, 207, 17, 224, 161, 177, 26, 225])
    const source = {
      ...valid,
      filename: name,
      relativePath: '01_现用知识库/' + name,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }
    const [row] = matchKnowledgeFiles([source], [syntheticFile(source.relativePath, bytes)])
    await expect(verifyKnowledgeFiles([row])).rejects.toThrow('不是明文 OOXML')
  })
})
