// @vitest-environment node
import fs from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { isEdition, toEngineHandshakeName } from '../../../cli/env.mjs'

function loadCommonJs(file, globals) {
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module, ...globals })
  return module.exports
}

describe('工控版发行身份', () => {
  it.each([
    ['new-memfit', 'NewMemfit', 'io.yaklang.new-memfit', 'memfit'],
    ['memfit', 'Memfit AI', 'io.yaklang.memfit', 'memfit'],
    ['yakit', 'Yakit', 'io.yaklang.yakit', 'yakit'],
    ['yakitEE', 'EnpriTrace', 'io.yaklang.enpritrace', 'enterprise'],
  ])('版本 %s 选择正确的产品及引擎握手', (edition, name, appId, handshake) => {
    const config = loadCommonJs('packageScript/electron-builder.config.js', {
      process: { env: { YAKIT_EDITION: edition, YAKIT_BUILTIN_ENGINE: 'on' } },
    })
    expect(isEdition(edition)).toBe(true)
    expect(toEngineHandshakeName(edition)).toBe(handshake)
    expect(config.productName).toBe(name)
    expect(config.appId).toBe(appId)
    expect(config.extraFiles.map(({ to }) => to)).toContain('bins/engine-version.txt')
    if (edition === 'new-memfit') {
      expect(config.extraMetadata.name).toBe(edition)
      expect(config.publish).toBeNull()
      expect(config.nsis.include).toBeUndefined()
      expect(config.extraFiles.map(({ to }) => to)).not.toContain('bins/scripts/google-chrome-plugin.zip')
    } else {
      expect(config.nsis.include).toBe('build/yakit_build.nsh')
      expect(config.publish[0].provider).toBe('generic')
    }
  })

  it.each([
    ['NewMemfit', true, undefined, true],
    ['new-memfit', true, undefined, true],
    ['yakit', false, 'new-memfit', true],
    ['memfit', true, 'new-memfit', false],
  ])('从 %s 的实际运行身份选择更新策略', (name, isPackaged, edition, industrial) => {
    const app = { isPackaged, getName: () => name }
    const runtime = loadCommonJs('app/main/desktopEdition.js', {
      process: { env: { YAKIT_EDITION: edition } },
      require: () => ({ app }),
    })
    expect(runtime.isNewMemfit()).toBe(industrial)
    expect(runtime.getEngineDatabaseEnv('memfit').YAK_DEFAULT_PROJECT_DATABASE_NAME).toBe(
      industrial ? 'default-new-memfit.db' : 'default-memfit.db',
    )
    expect(runtime.getEngineDatabaseEnv('yakit')).toEqual(
      industrial ? { YAK_DEFAULT_PROJECT_DATABASE_NAME: 'default-new-memfit.db' } : {},
    )
    if (industrial) expect(runtime.assertClientUpdateAvailable).toThrow('专属安装包')
    else expect(runtime.assertClientUpdateAvailable).not.toThrow()
  })

  it.each(['uiOperate', 'newUiOperate'])('%s 更新检查不会误连旧版发布源', async (folder) => {
    const handlers = new Map()
    const electron = {
      app: { getVersion: () => '1.0.0' },
      ipcMain: { handle: (channel, cb) => handlers.set(channel, cb) },
    }
    const fetchYakit = vi.fn().mockResolvedValue('2.0.0')
    const register = loadCommonJs(`app/main/${folder}/yaklangAndYakit.js`, {
      require: (id) => {
        if (id === 'electron') return electron
        if (id === '../desktopEdition') return { isNewMemfit: () => true }
        if (id === '../handlers/utils/network') return { fetchLatestYakitVersion: fetchYakit }
        return {}
      },
    })
    if (folder === 'uiOperate') register({}, null)
    else register.registerNewIPC({}, null, '')
    const version = await handlers.get('fetch-latest-yakit-version')(null, { releaseEditionName: 'Yakit' })
    expect(version).toBe('1.0.0')
    expect(fetchYakit).not.toHaveBeenCalled()
  })
})
