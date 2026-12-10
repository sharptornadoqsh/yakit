import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  AdjustmentsOutlined,
  BookOpenOutlined,
  CubeOutlined,
  FolderOutlined,
  PuzzleOutlined,
  SearchOutlined,
  XOutlined,
} from '@yakit-libs/yakit-ui-icons/outline'
import { defaultScenario, listScenarios } from './scenarioCatalog'
import { DrawingLookup, LengthTool } from './ScenarioTools'
import type { WorkSession } from './sessionData'
import styles from './IndustrialResourcePicker.module.scss'

const categories = [
  ['skills', '技能', PuzzleOutlined],
  ['library', '知识库', BookOpenOutlined],
  ['tools', '工具', AdjustmentsOutlined],
  ['files', '文件系统', FolderOutlined],
  ['scene', '场景', CubeOutlined],
] as const
export type ResourceTab = (typeof categories)[number][0]
interface Props {
  tab: ResourceTab
  onTab(tab: ResourceTab): void
  session: WorkSession
  libraries: { id: string; name: string }[]
  disabled: boolean
  pickScene(id: string): void
  toggleLibrary(id: string): void
  pickFiles(): void
  openKnowledge(): void
  close(): void
}
const empty = {
  skills: '当前场景没有单独配置的部件技能。',
  library: '本机还没有可选知识库。',
  tools: '当前场景未配置工具。',
  files: '本批还没有图纸附件。',
  scene: '没有可选场景。',
}

export default function IndustrialResourcePicker({
  tab,
  onTab,
  session,
  libraries,
  disabled,
  pickScene,
  toggleLibrary,
  pickFiles,
  openKnowledge,
  close,
}: Props) {
  const [query, setQuery] = useState('')
  const [catalog] = useState(() => {
    try {
      return { scenes: listScenarios(), error: false }
    } catch {
      return { scenes: [defaultScenario], error: true }
    }
  })
  const id = useId()
  const search = useRef<HTMLInputElement>(null)
  useEffect(() => {
    search.current?.focus()
  }, [])
  const scene = catalog.scenes.find((item) => item.id === session.scene)
  const term = query.trim().toLocaleLowerCase()
  const matches = (...words: string[]) => words.some((word) => word.toLocaleLowerCase().includes(term))
  const active = categories.find(([key]) => key === tab)!
  let rows: ReactNode[]
  if (tab === 'scene') {
    rows = catalog.scenes
      .filter((s) => matches(s.title, s.id))
      .map((s) => (
        <button
          key={s.id}
          type="button"
          className={styles.row}
          disabled={disabled || !!session.flow}
          aria-pressed={scene?.id === s.id}
          onClick={() => {
            pickScene(s.id)
            close()
          }}
        >
          <strong>{s.title}</strong>
          <small>{s.id === defaultScenario.id ? '图纸核对与工艺制卡' : '本机导入 · 修订 ' + s.revision}</small>
          {s.id === scene?.id && <span>当前</span>}
        </button>
      ))
  } else if (tab === 'library') {
    rows = libraries
      .filter((l) => matches(l.name))
      .map((l) => (
        <label key={l.id} className={styles.row}>
          <input
            type="checkbox"
            disabled={disabled}
            checked={session.libraryIds.includes(l.id)}
            onChange={() => toggleLibrary(l.id)}
          />
          <strong>{l.name}</strong>
        </label>
      ))
  } else if (tab === 'files') {
    rows = session.drawings
      .filter((f) => matches(f.name))
      .map((f, i) => (
        <details key={f.name + ':' + i}>
          <summary>{f.name}</summary>
          <p>{f.result || '已附在本批，尚无识别结果。'}</p>
        </details>
      ))
  } else if (tab === 'tools') {
    rows = (scene?.tools || [])
      .filter((t) => matches(t.title))
      .map((t) => (
        <details key={t.id}>
          <summary>{t.title}</summary>
          {t.type === 'length' ? <LengthTool tool={t} /> : <DrawingLookup title={t.title} parts={session.candidates} />}
        </details>
      ))
  } else {
    rows = (scene?.components || []).flatMap((c) =>
      Object.entries(c.cards).flatMap(([kind, spec]) => {
        if (c.name === '*' && !spec.fields.length && !spec.ruleKeys.length) return []
        const title = (c.name === '*' ? '其他部件' : c.name) + ' · ' + (kind === 'assembly' ? '装配卡' : '机加卡')
        if (!matches(title, ...spec.fields, ...spec.ruleKeys)) return []
        return [
          <details key={kind + ':' + c.name}>
            <summary>{title}</summary>
            <p>
              匹配部件制卡时自动应用。必填字段：{spec.fields.join('、') || '无额外要求'}；必需规则：
              {spec.ruleKeys.join('、') || '无额外要求'}。
            </p>
          </details>,
        ]
      }),
    )
  }

  return (
    <section
      role="dialog"
      aria-label="引用资源"
      className={styles.picker}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
      }}
    >
      <div className={styles.search}>
        <SearchOutlined size={17} aria-hidden="true" />
        <input
          ref={search}
          type="search"
          aria-label="搜索引用资源"
          placeholder="搜索你想引用的资源…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button type="button" onClick={close} aria-label="关闭资源选择">
          <XOutlined size={16} />
        </button>
      </div>
      <div className={styles.tabs} role="tablist" aria-label="资源分类">
        {categories.map(([key, label, Icon], i) => (
          <button
            key={key}
            type="button"
            role="tab"
            id={id + key}
            aria-controls={id + 'panel'}
            aria-selected={key === tab}
            tabIndex={key === tab ? 0 : -1}
            onClick={() => onTab(key)}
            onKeyDown={(e) => {
              const dest =
                e.key === 'ArrowRight'
                  ? (i + 1) % categories.length
                  : e.key === 'ArrowLeft'
                    ? (i + categories.length - 1) % categories.length
                    : e.key === 'Home'
                      ? 0
                      : e.key === 'End'
                        ? categories.length - 1
                        : -1
              if (dest === -1) return
              e.preventDefault()
              const next = categories[dest][0]
              onTab(next)
              document.getElementById(id + next)?.focus()
            }}
          >
            <Icon size={15} aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={id + 'panel'} aria-labelledby={id + tab} className={styles.panel}>
        <div className={styles.count}>
          {term ? '搜索结果' : '全部' + active[1]} <span>{rows.length}</span>
        </div>
        {catalog.error && tab === 'scene' && <p role="alert">本机场景配置读取失败，当前仅显示内置工控场景。</p>}
        {rows.length ? rows : <p className={styles.empty}>{term ? '没有匹配的资源，请更换关键词。' : empty[tab]}</p>}
        {tab === 'library' && !libraries.length && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              close()
              openKnowledge()
            }}
          >
            打开资料导入
          </button>
        )}
        {tab === 'files' && (
          <button
            type="button"
            disabled={disabled || !!session.flow}
            onClick={() => {
              close()
              pickFiles()
            }}
          >
            选择本批图纸文件
          </button>
        )}
        {session.flow && (tab === 'scene' || tab === 'files') && <small>范围已核定，本批场景与图纸已锁定。</small>}
      </div>
    </section>
  )
}
