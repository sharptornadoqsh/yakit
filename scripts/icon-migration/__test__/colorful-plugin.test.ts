import { describe, expect, it, vi } from 'vitest'
import { parseAst } from 'vite'
import { yakitUiIconsPurePlugin } from '../../../app/renderer/vite-plugins/yakitUiIconsPurePlugin.mts'
import {
  consumerCode,
  displayName,
  entryCode,
  entryId,
  factoryCode,
  factoryId,
  families,
  publicName,
  unusedDisplayName,
} from '../__fixtures__/colorful-plugin-fixtures'

type Plugins = ReturnType<typeof yakitUiIconsPurePlugin>
type Plugin = Plugins[number]

const context = { parse: parseAst }

function pluginByName(plugins: Plugins, name: string): Plugin {
  const plugin = plugins.find((candidate) => candidate.name === name)
  if (!plugin) throw new Error(`Missing fixture plugin: ${name}`)
  return plugin
}

function transform(plugin: Plugin, code: string, id: string) {
  if (!('transform' in plugin) || typeof plugin.transform !== 'function') {
    throw new Error(`Plugin ${plugin.name} does not expose a transform hook`)
  }
  return plugin.transform.call(context, code, id)
}

function preparePlugin(strictImportRoot?: string, source = consumerCode) {
  const plugins = yakitUiIconsPurePlugin(strictImportRoot)
  const factoryPlugin = pluginByName(plugins, 'yakit-ui-icons-pure-factories')
  const consumerPlugin = pluginByName(plugins, 'yakit-ui-icons-consumer-import-guard')
  transform(consumerPlugin, source, '/fixture/src/consumer.tsx')
  const transformed = new Map<string, string>()
  for (const family of families) {
    const result = transform(factoryPlugin, factoryCode(family), factoryId(family))
    transformed.set(family, result?.code ?? '')
    transform(factoryPlugin, entryCode(family), entryId(family))
  }
  return { plugin: factoryPlugin, consumer: consumerPlugin, transformed }
}

function bundleCode(overrides: Partial<Record<(typeof families)[number], string>> = {}) {
  return {
    'icons.js': {
      type: 'chunk' as const,
      fileName: 'icons.js',
      isEntry: true,
      imports: [],
      dynamicImports: [],
      code: '',
      modules: Object.fromEntries(
        families.map((family) => [
          factoryId(family),
          {
            code: overrides[family] ?? `const retained = '${displayName(family)}'`,
            renderedExports: [] as string[],
          },
        ]),
      ),
    },
  }
}

describe('yakitUiIconsPurePlugin colorful and three-family accounting', () => {
  it('isolates and marks outline, solid, and colorful factories while resolving aliases', () => {
    const { plugin, transformed } = preparePlugin()
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)

    for (const family of families) {
      expect(transformed.get(family)).toContain(`/* @__PURE__ */ makeIcon(renderUsed, '${displayName(family)}')`)
      expect(transformed.get(family)).toContain(`const usedFactory =`)
      expect(transformed.get(family)).not.toContain(`usedFactory = makeIcon`)
    }

    expect(() => plugin.generateBundle({}, bundleCode())).not.toThrow()
    expect(info).toHaveBeenCalledTimes(3)
    info.mockRestore()
  })

  it.each([
    ['package root', "import { Anything } from '@yakit-libs/yakit-ui-icons'"],
    ['registry', "import { registry } from '@yakit-libs/yakit-ui-icons/registry'"],
  ])('rejects %s imports', (_label, code) => {
    const plugin = pluginByName(yakitUiIconsPurePlugin(), 'yakit-ui-icons-consumer-import-guard')
    expect(() => transform(plugin, code, '/fixture/src/forbidden.ts')).toThrow(/package root\/registry/)
  })

  it.each([
    ['namespace', "import * as Icons from '@yakit-libs/yakit-ui-icons/colorful'"],
    ['default', "import Icons from '@yakit-libs/yakit-ui-icons/outline'"],
  ])('rejects %s family imports', (_label, code) => {
    const plugin = pluginByName(yakitUiIconsPurePlugin(), 'yakit-ui-icons-consumer-import-guard')
    expect(() => transform(plugin, code, '/fixture/src/forbidden.ts')).toThrow(/Only static named/)
  })

  it('ignores type-only family imports during runtime retention accounting', () => {
    const plugins = yakitUiIconsPurePlugin()
    transform(
      pluginByName(plugins, 'yakit-ui-icons-consumer-import-guard'),
      `import type { ${publicName('outline')} } from '@yakit-libs/yakit-ui-icons/outline'`,
      '/fixture/src/type-only.ts',
    )

    expect(() => pluginByName(plugins, 'yakit-ui-icons-pure-factories').generateBundle({}, {})).not.toThrow()
  })

  it('fails closed on mixed and unknown displayName suffixes', () => {
    const mixed = factoryCode('outline').replace(unusedDisplayName('outline'), 'WrongFamilySolid')
    const unknown = factoryCode('outline').replace(displayName('outline'), 'UnknownIcon')

    expect(() =>
      transform(pluginByName(yakitUiIconsPurePlugin(), 'yakit-ui-icons-pure-factories'), mixed, factoryId('outline')),
    ).toThrow(/Mixed/)
    expect(() =>
      transform(pluginByName(yakitUiIconsPurePlugin(), 'yakit-ui-icons-pure-factories'), unknown, factoryId('outline')),
    ).toThrow(/Unknown/)
  })

  it('fails closed on missing and ambiguous public/internal/displayName mappings', () => {
    const missing = preparePlugin()
    transform(
      missing.plugin,
      entryCode('outline').replace('a as usedLocal', 'missing as usedLocal'),
      entryId('outline'),
    )
    expect(() => missing.plugin.generateBundle({}, bundleCode())).toThrow(/Missing.*mapping/)

    const ambiguous = preparePlugin()
    transform(
      ambiguous.plugin,
      entryCode('outline').replace(
        `usedLocal as ${publicName('outline')}`,
        `usedLocal as ${publicName('outline')}, usedLocal as OutlineAliasOutlined`,
      ),
      entryId('outline'),
    )
    expect(() => ambiguous.plugin.generateBundle({}, bundleCode())).toThrow(/Ambiguous/)
  })

  it('rejects retained-unimported and imported-not-retained factories', () => {
    const retainedUnused = preparePlugin()
    expect(() =>
      retainedUnused.plugin.generateBundle(
        {},
        bundleCode({ outline: `'${displayName('outline')}', '${unusedDisplayName('outline')}'` }),
      ),
    ).toThrow(/retained unimported/)

    const missingRetained = preparePlugin()
    expect(() => missingRetained.plugin.generateBundle({}, bundleCode({ colorful: 'const none = 1' }))).toThrow(
      /was not retained/,
    )
  })
})

describe('独立入口的共享图标裁剪', () => {
  const root = '/fixture/src/IndustrialWorkbench'
  const outlineImport = (name: string) => `import { ${name} } from '@yakit-libs/yakit-ui-icons/outline'`

  it('允许同一共享模块的未使用导出连同图标被裁剪，完整入口仍严格检查', () => {
    const source = `${consumerCode}
      ${outlineImport(unusedDisplayName('outline'))}
      export const reviewIcon = ${unusedDisplayName('outline')}
      export const model = 1`
    for (const strictRoot of [root, undefined]) {
      const { plugin, consumer } = preparePlugin(strictRoot, source)
      transform(consumer, outlineImport(publicName('outline')), root + '/Chat.tsx')
      const output = bundleCode()
      output['icons.js'].modules['/fixture/src/consumer.tsx'] = { code: 'const model = 1', renderedExports: ['model'] }
      const verify = () => plugin.generateBundle({}, output)
      if (strictRoot) expect(verify).not.toThrow()
      else expect(verify).toThrow('was not retained')
    }
  })

  it('工控自身的图标仍必须保留，Windows 路径也识别为入口目录', () => {
    const { plugin, consumer } = preparePlugin(root)
    transform(consumer, outlineImport(publicName('outline')), root.replaceAll('/', '\\') + '\\Chat.tsx')
    expect(() => plugin.generateBundle({}, bundleCode({ outline: '' }))).toThrow('was not retained')
  })

  it.each(['公开入口', '内部工厂'])('共享模块在%s仍有使用记录时，缺少真实工厂会报错', (evidence) => {
    const { plugin } = preparePlugin(root)
    const output = bundleCode({ colorful: '' })
    const modules = output['icons.js'].modules
    if (evidence === '公开入口') {
      modules[entryId('colorful')] = { code: '', renderedExports: [publicName('colorful')] }
    } else {
      modules[factoryId('colorful')].renderedExports = ['a']
    }
    modules['/fixture/src/consumer.tsx'] = { code: `console.log('${displayName('colorful')}')`, renderedExports: [] }
    expect(() => plugin.generateBundle({}, output)).toThrow(
      `was not retained: ${publicName('colorful')} -> ${displayName('colorful')}`,
    )
  })

  it('共享模式不允许保留未声明的工厂，也不放过不存在的公开映射', () => {
    const { plugin, consumer } = preparePlugin(root)
    const extra = bundleCode({ solid: `'${displayName('solid')}' + '${unusedDisplayName('solid')}'` })
    expect(() => plugin.generateBundle({}, extra)).toThrow('retained unimported')
    const viaBinding = bundleCode()
    viaBinding['icons.js'].modules[factoryId('solid')].renderedExports = ['a', 'b']
    expect(() => plugin.generateBundle({}, viaBinding)).toThrow('retained unimported')
    transform(consumer, outlineImport('NoSuchOutlined'), '/fixture/src/shared.ts')
    expect(() => plugin.generateBundle({}, bundleCode())).toThrow('imported public mapping: NoSuchOutlined')
  })

  it('原始代码不可见的延迟块可由自身的工厂导出证明保留', () => {
    const { plugin, consumer } = preparePlugin(root)
    transform(consumer, outlineImport(publicName('outline')), root + '/Chat.tsx')
    const output = bundleCode()
    delete output['icons.js'].modules[factoryId('outline')]
    const lazy = {
      ...output['icons.js'],
      isEntry: false,
      fileName: 'model.js',
      modules: { [factoryId('outline')]: { code: null, renderedExports: ['a'] } },
    }
    expect(() => plugin.generateBundle({}, { ...output, 'model.js': lazy })).not.toThrow()
  })
})
