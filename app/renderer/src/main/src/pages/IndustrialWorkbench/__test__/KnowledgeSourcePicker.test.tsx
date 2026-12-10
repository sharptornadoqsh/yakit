import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createHash, webcrypto } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import KnowledgeSourcePicker from '../KnowledgeSourcePicker'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('选目录或核验摘要不自动提交，只在人工确认后传回所选文件及未批准状态', async () => {
  vi.stubGlobal('crypto', webcrypto)
  const bytes = new TextEncoder().encode('人工样例')
  const hash = createHash('sha256').update(bytes).digest('hex')
  const csv = [
    '序号,归属,所属库,文档名称,分类,文档状态,分块数,明确启用分块数,工程批准记录,原文件路径,SHA256',
    '1,现用库,示例,甲.md,规范,启用,1,1,未批准,01_现用知识库/甲.md,' + hash,
    '2,现用库,示例,乙.md,规范,停用,2,0,未记录,01_现用知识库/乙.md,' + hash,
  ].join('\n')
  const index = Object.assign(new File([csv], '资料目录.csv'), { text: async () => csv })
  function source(name: string) {
    const file = new File([bytes], name)
    Object.defineProperty(file, 'webkitRelativePath', { value: '包/01_现用知识库/' + name })
    return Object.assign(file, { arrayBuffer: vi.fn(async () => Uint8Array.from(bytes).buffer) })
  }
  const active = source('甲.md'),
    inactive = source('乙.md')
  const confirm = vi.fn()
  render(<KnowledgeSourcePicker onConfirm={confirm} />)
  fireEvent.click(screen.getByText('目录筛选导入'))
  fireEvent.change(screen.getByLabelText('资料目录 CSV'), { target: { files: [index] } })
  await waitFor(() => expect((screen.getByLabelText('资料包根目录') as HTMLInputElement).disabled).toBe(false))
  fireEvent.change(screen.getByLabelText('资料包根目录'), { target: { files: [active, inactive] } })
  expect((screen.getByLabelText('乙.md') as HTMLInputElement).disabled).toBe(true)
  expect(active.arrayBuffer).not.toHaveBeenCalled()
  expect(inactive.arrayBuffer).not.toHaveBeenCalled()
  fireEvent.click(screen.getByLabelText('甲.md'))
  fireEvent.click(screen.getByText('核验所选原件'))
  const apply = await screen.findByText('确认将这些资料选入建库清单')
  expect(confirm).not.toHaveBeenCalled()
  fireEvent.click(apply)
  expect(confirm).toHaveBeenCalledWith(
    [active],
    [expect.objectContaining({ relativePath: '01_现用知识库/甲.md', sha256: hash, approval: '未批准' })],
  )
  expect(inactive.arrayBuffer).not.toHaveBeenCalled()
})
