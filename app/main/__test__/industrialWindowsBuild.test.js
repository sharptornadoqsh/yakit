// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { parse } from 'yaml'
import { stageEngine, verifyInstaller } from '../../../scripts/new-memfit-windows.mjs'

const require = createRequire(import.meta.url)
const { jobs } = parse(
  await readFile(new URL('../../../.github/workflows/multi-platform-build.yml', import.meta.url), 'utf8'),
)
const native = jobs.build_new_memfit_windows
const original = jobs.build_yakit
const sign = jobs.sign_windows
const checkout = (job) => job.steps.find((s) => s.uses === 'actions/checkout@v4')

it('仅工控 Windows 使用独立原生作业，检出前核对分支，测试与渲染命令和原作业共用', () => {
  expect(native.if).toBe("${{ inputs.version == 'new-memfit' && inputs.platform == 'windows' }}")
  expect(original.if).toBe("${{ inputs.version != 'new-memfit' || inputs.platform != 'windows' }}")
  expect(native['runs-on']).toBe('windows-2022')
  expect(original['runs-on']).toBe('macos-15')
  expect(native.steps[0]).toEqual(original.steps[0])
  expect(native.steps[0].run).toContain('refs/heads/gongkong')
  expect(checkout(native).with.ref).toBe('${{ github.sha }}')
  expect(native.defaults.run.shell).toBe('bash')
  for (const name of ['验证工控流程、知识库与桌面接口', 'Build Renders']) {
    expect(native.steps.find((s) => s.name === name)).toEqual(original.steps.find((s) => s.name === name))
  }
  const commands = native.steps.map((s) => s.run || '').join('\n')
  expect(commands).not.toMatch(/\/usr\/local\/bin|\bbrew\b|pack-renyan|git (checkout|switch|clone)/)
  expect(commands).toContain('yarn cli pack -s win -v new-memfit')
})

it('可选签名依赖成功的产出方，沿用同次运行同一提交，只覆盖指定安装包', () => {
  expect(sign.needs).toEqual(expect.arrayContaining(['build_yakit', 'build_new_memfit_windows']))
  expect(sign.if).toContain('!cancelled() && !failure()')
  expect(sign.if).toContain(
    "(needs.build_new_memfit_windows.result == 'success' || needs.build_yakit.result == 'success')",
  )
  expect(sign.if).toContain("(inputs.version != 'new-memfit' || inputs.sign)")
  expect(checkout(sign).with.ref).toBe(checkout(original).with.ref)
  expect(sign.env.WIN_ARTIFACT).toBe(
    '${{ needs.build_new_memfit_windows.outputs.win_artifact || needs.build_yakit.outputs.win_artifact }}',
  )
  expect(sign.steps.find((s) => s.uses === 'actions/download-artifact@v4').with).toEqual({
    name: '${{ env.WIN_ARTIFACT }}',
    path: 'release',
  })
  expect(sign.steps.find((s) => s.uses === './.github/actions/sign-windows').with.pattern).toBe(
    '${{ env.WIN_ARTIFACT }}',
  )
  expect(sign.steps.at(-1).with).toMatchObject({ path: 'release/${{ env.WIN_ARTIFACT }}', overwrite: true })
  expect(native.outputs.win_artifact).toBe('${{ steps.installer.outputs.win_artifact }}')
  expect(native.steps.at(-1).with).toMatchObject({
    path: 'release/${{ steps.installer.outputs.win_artifact }}',
    'if-no-files-found': 'error',
  })
})

describe('工控 Windows 产物约定（合成文件）', () => {
  let root, scratch
  const version = '1.4.9-beta10'
  const payload = Buffer.from('仅作归档校验的合成数据')
  const digest = createHash('sha256').update(payload).digest('hex')
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'industrial-win-test-'))
    scratch = path.join(root, 'scratch')
    await mkdir(scratch)
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  async function product(legacy, name = 'new-memfit') {
    const pkg = { version: '1.2.3-ce', name, productName: 'NewMemfit' }
    const app = path.join(root, 'release/win-unpacked')
    await mkdir(path.join(app, 'resources'), { recursive: true })
    await mkdir(path.join(app, 'bins'))
    const json = path.join(root, 'fixture-json')
    await mkdir(json)
    await writeFile(path.join(root, 'package.json'), JSON.stringify(pkg))
    await writeFile(path.join(json, 'package.json'), JSON.stringify(pkg))
    await require('@electron/asar').createPackage(json, path.join(app, 'resources/app.asar'))
    const installer = 'NewMemfit-1.2.3-windows' + (legacy ? '-legacy' : '') + '-amd64.exe'
    await writeFile(path.join(root, 'release', installer), payload)
    await writeFile(path.join(app, 'NewMemfit.exe'), payload)
    return { app, installer }
  }
  it.each([false, true])('预置标准名称的完整引擎并核对成品，legacy=%s', async (legacy) => {
    const { app, installer } = await product(legacy)
    const options = { version: legacy ? '' : version, legacy, omitVersion: legacy, withEngine: true }
    const calls = []
    await stageEngine(root, scratch, options, async (url, destination) => {
      calls.push(url)
      await writeFile(
        destination,
        url.endsWith('/latest/version.txt') ? version + '\r\n' : url.endsWith('.sha256.txt') ? digest : payload,
      )
    })
    const source = 'yak_windows_' + (legacy ? 'legacy_' : '') + 'amd64.exe'
    expect(calls.some((u) => u.endsWith('/latest/version.txt'))).toBe(legacy)
    expect(calls.at(-2)).toContain('/' + version + '/' + source)
    expect(calls.at(-1)).toBe(calls.at(-2) + '.sha256.txt')
    const zip = path.join(root, 'bins/yak_windows_amd64.zip')
    const entry = new (require('adm-zip'))(zip).getEntries()
    expect(entry.map((e) => e.entryName)).toEqual(['bins/yak_windows_amd64.exe'])
    expect(entry[0].getData()).toEqual(payload)
    await copyFile(zip, path.join(app, 'bins/yak.zip'))
    if (legacy)
      await expect(readFile(path.join(root, 'bins/engine-version.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    else await copyFile(path.join(root, 'bins/engine-version.txt'), path.join(app, 'bins/engine-version.txt'))
    expect(await verifyInstaller(root, options)).toBe(installer)
    await writeFile(path.join(app, 'bins/yak.zip'), '损坏')
    await expect(verifyInstaller(root, options)).rejects.toThrow('归档不一致')
  })
  it('SHA256 不匹配时不生成归档', async () => {
    await expect(
      stageEngine(root, scratch, { version, legacy: false, omitVersion: false }, async (url, dest) => {
        await writeFile(dest, url.endsWith('.sha256.txt') ? '0'.repeat(64) : payload)
      }),
    ).rejects.toThrow('SHA256')
    await expect(readFile(path.join(root, 'bins/yak_windows_amd64.zip'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('不内置引擎时拒绝夹带旧归档', async () => {
    const { app, installer } = await product(false)
    const options = { withEngine: false, omitVersion: false, legacy: false }
    expect(await verifyInstaller(root, options)).toBe(installer)
    await writeFile(path.join(app, 'bins/yak.zip'), payload)
    await expect(verifyInstaller(root, options)).rejects.toThrow('构建选项不符')
  })
  it('不上传其他发行版的程序', async () => {
    await product(false, 'memfit')
    await expect(verifyInstaller(root, { legacy: false, withEngine: false })).rejects.toThrow('发行身份')
  })
})
