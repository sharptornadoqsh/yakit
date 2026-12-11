import { existsSync } from 'node:fs'
import { appendFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { downloadEngine, writeEngineArchive } from './release/engine.mjs'
import { download, hashFile } from './release/io.mjs'
import enginePackaging from '../packageScript/buildHook/enginePackaging.js'

const require = createRequire(import.meta.url)
const archivePath = enginePackaging.engineArchiveFor('win32', 'x64')
const versionFile = 'bins/engine-version.txt'

// 下载的原件放在运行器的临时目录，只有核对过 SHA256 的标准名称进入工控安装包。
export async function stageEngine(root, scratch, { version, legacy, omitVersion }, transfer = download) {
  let requested = version.trim()
  if (!requested) {
    const latest = path.join(scratch, 'latest-version.txt')
    await transfer('https://yaklang.oss-accelerate.aliyuncs.com/yak/latest/version.txt', latest)
    requested = (await readFile(latest, 'utf8')).trim()
  }
  const target = { edition: 'new-memfit', platform: 'win32', arch: 'x64', legacy }
  const engine = await downloadEngine(target, requested, scratch, { fetch: transfer })
  await mkdir(path.join(root, 'bins'), { recursive: true })
  writeEngineArchive(engine.binary, path.join(root, archivePath))
  const marker = path.join(root, versionFile)
  if (omitVersion) await rm(marker, { force: true })
  else await writeFile(marker, engine.version + '\n')
  return engine
}

export async function verifyInstaller(root, { legacy, withEngine, omitVersion }) {
  const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
  const name = `NewMemfit-${version.replace(/-ce$/, '').replace(/-ee$/, '')}-windows${
    legacy ? '-legacy' : ''
  }-amd64.exe`
  const release = path.join(root, 'release')
  const app = path.join(release, 'win-unpacked')
  for (const file of [path.join(release, name), path.join(app, 'NewMemfit.exe')]) {
    const info = await stat(file)
    if (!info.isFile() || !info.size) throw new Error('缺少有效的 Windows 成品：' + file)
  }
  const asar = path.join(app, 'resources/app.asar')
  const { extractFile } = require('@electron/asar')
  const manifest = JSON.parse(extractFile(asar, 'package.json').toString('utf8'))
  if (manifest.name !== 'new-memfit' || manifest.version !== version)
    throw new Error('打包后的发行身份或版本号与 NewMemfit 不符。')

  const embedded = path.join(app, 'bins/yak.zip')
  if (existsSync(embedded) !== withEngine || existsSync(path.join(app, versionFile)) !== (withEngine && !omitVersion))
    throw new Error('成品中的内置引擎或版本文件与构建选项不符。')
  if (withEngine && (await hashFile(embedded)) !== (await hashFile(path.join(root, archivePath))))
    throw new Error('成品中的引擎归档与准备好的归档不一致。')
  return name
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const root = process.cwd()
  const options = {
    legacy: process.env.WIN_LEGACY === 'true',
    omitVersion: process.env.OMIT_ENGINE_VERSION === 'true',
    withEngine: process.env.YAKIT_BUILTIN_ENGINE === 'on',
    version: process.env.REQUESTED_ENGINE_VERSION || '',
  }
  if (process.argv[2] === 'engine') {
    const scratch = path.join(process.env.RUNNER_TEMP, 'new-memfit-engine')
    const engine = await stageEngine(root, scratch, options)
    console.log(`已校验引擎 ${engine.version} / ${engine.source}，SHA256：${engine.sourceSha256}`)
  } else if (process.argv[2] === 'verify') {
    const name = await verifyInstaller(root, options)
    await appendFile(process.env.GITHUB_OUTPUT, `win_artifact=${name}\n`)
    console.log('已核对工控 Windows 成品：' + name)
  } else throw new Error('请选择 engine 或 verify。')
}
