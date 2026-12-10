// @vitest-environment node
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { validateRendererArtifacts } from '../../../scripts/build-electron.mjs'

it('拒绝把两种发行版的渲染资源装反', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'industrial-entry-test-'))
  const files = ['main/index.html', 'main/yakit-aux.html', 'main/theme.css', 'link/engine-link.html', 'link/theme.css']
    .map((f) => 'app/renderer/pages/' + f)
    .concat(['app/renderer/electron/electron.html', 'app/protos/grpc.proto', 'app/assets/导入模板.xlsx'])
  try {
    for (const file of files) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true })
      await writeFile(path.join(root, file), '')
    }
    await expect(validateRendererArtifacts(root, 'memfit')).resolves.toBeUndefined()
    await expect(validateRendererArtifacts(root, 'new-memfit')).rejects.toThrow('不匹配')
    await writeFile(path.join(root, files[0]), '<meta name="workbench-edition" content="new-memfit">')
    await expect(validateRendererArtifacts(root, 'new-memfit')).resolves.toBeUndefined()
    await expect(validateRendererArtifacts(root, 'memfit')).rejects.toThrow('不匹配')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
