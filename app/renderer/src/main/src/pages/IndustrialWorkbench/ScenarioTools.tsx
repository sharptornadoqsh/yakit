import React, { useState } from 'react'
import type { PartSpec } from './cardWorkflow'
import { downloadRecord } from './cardRecords'
import {
  convertLength,
  defaultScenario,
  importScenario,
  listScenarios,
  lookupDrawings,
  type IndustrialScenario,
  type LengthUnit,
} from './scenarioCatalog'

interface Props {
  sceneId: string
  locked: boolean
  parts: Pick<PartSpec, 'name' | 'drawingNumber' | 'source'>[]
  onSelect(id: string): void
}
const units: LengthUnit[] = ['μm', 'mm', 'cm', 'm', 'in']
const messageOf = (error: unknown) => (error instanceof Error ? error.message : '场景操作失败。')

export function LengthTool({ tool }: { tool: Extract<IndustrialScenario['tools'][number], { type: 'length' }> }) {
  const [input, setInput] = useState('')
  const [from, setFrom] = useState(tool.from)
  const [to, setTo] = useState(tool.to)
  let output = ''
  if (input.trim()) {
    try {
      output = convertLength(input, from, to) + ' ' + to
    } catch (e) {
      output = messageOf(e)
    }
  }
  return (
    <fieldset>
      <legend>{tool.title}</legend>
      <label>
        数值 <input inputMode="decimal" value={input} onChange={(e) => setInput(e.target.value)} />
      </label>
      <label>
        从{' '}
        <select value={from} onChange={(e) => setFrom(e.target.value as LengthUnit)}>
          {units.map((u) => (
            <option key={u}>{u}</option>
          ))}
        </select>
      </label>
      <label>
        换为{' '}
        <select value={to} onChange={(e) => setTo(e.target.value as LengthUnit)}>
          {units.map((u) => (
            <option key={u}>{u}</option>
          ))}
        </select>
      </label>
      <output aria-live="polite">{output}</output>
    </fieldset>
  )
}
export function DrawingLookup({ title, parts }: { title: string; parts: Props['parts'] }) {
  const [keyword, setKeyword] = useState('')
  const matches = lookupDrawings(parts, keyword)
  return (
    <fieldset>
      <legend>{title}</legend>
      <label>
        图号或图名 <input value={keyword} onChange={(e) => setKeyword(e.target.value)} />
      </label>
      {keyword.trim() && <p>本套匹配 {matches.length} 条</p>}
      <ul>
        {matches.map((p, i) => (
          <li key={i}>
            {p.drawingNumber || '图号待补'} · {p.name || '图名待补'} · {p.source || '来源待补'}
          </li>
        ))}
      </ul>
    </fieldset>
  )
}

export default function ScenarioTools({ sceneId, locked, parts, onSelect }: Props) {
  const [{ scenarios, notice }, setCatalog] = useState(() => {
    try {
      return { scenarios: listScenarios(), notice: '' }
    } catch (e) {
      return { scenarios: [defaultScenario], notice: '读取已保存的场景失败：' + messageOf(e) }
    }
  })
  const setNotice = (notice: string) => setCatalog((prev) => ({ ...prev, notice }))
  const [draft, setDraft] = useState('')
  const scene = scenarios.find((s) => s.id === sceneId)
  function save(raw: string) {
    try {
      const saved = importScenario(raw)
      setCatalog({
        scenarios: listScenarios(),
        notice: '已保存场景：' + saved.title + '，修订 ' + saved.revision + '。',
      })
      onSelect(saved.id)
      setDraft('')
    } catch (e) {
      setNotice('未导入：' + messageOf(e))
    }
  }
  return (
    <div>
      <label>
        工控场景{' '}
        <select value={sceneId} disabled={locked} onChange={(e) => onSelect(e.target.value)}>
          <option value="">选择工控场景</option>
          {sceneId && !scene && <option value={sceneId}>当前场景配置缺失</option>}
          {scenarios.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
              {s.id === defaultScenario.id ? '' : ' · 修订 ' + s.revision}
            </option>
          ))}
        </select>
      </label>
      <details>
        <summary>场景工具与配置</summary>
        {scene?.tools.map((tool) =>
          tool.type === 'length' ? (
            <LengthTool key={[scene.id, scene.revision, tool.id].join('/')} tool={tool} />
          ) : (
            <DrawingLookup key={[scene.id, scene.revision, tool.id].join('/')} title={tool.title} parts={parts} />
          ),
        )}
        <p>换算和查询仅供核对，不会回填为工艺依据。</p>
        <details>
          <summary>管理部件技能与场景文件</summary>
          <p>每种部件可独立指定卡型、必需字段和规则键。导出后可在另一台设备导入；正在执行的任务使用启动时的要求。</p>
          <button
            type="button"
            onClick={() => downloadRecord((scene || defaultScenario).id + '.json', scene || defaultScenario)}
          >
            导出所选场景
          </button>
          <label>
            导入场景文件{' '}
            <input
              type="file"
              accept=".json,application/json"
              disabled={locked}
              onChange={async (e) => {
                const file = e.currentTarget.files?.[0]
                e.currentTarget.value = ''
                if (!file) return
                try {
                  if (file.size > 256 * 1024) throw new Error('文件超过 256 KiB。')
                  save(await file.text())
                } catch (error) {
                  setNotice(messageOf(error))
                }
              }}
            />
          </label>
          <button
            type="button"
            disabled={locked}
            onClick={() => {
              const base = scene || defaultScenario
              setDraft(
                JSON.stringify(
                  {
                    ...base,
                    id: base.id === defaultScenario.id ? 'workshop-cards' : base.id,
                    revision: base.id === defaultScenario.id ? 1 : base.revision + 1,
                    title: base.id === defaultScenario.id ? '车间制卡' : base.title,
                  },
                  null,
                  2,
                ),
              )
            }}
          >
            编辑配置副本
          </button>
          {draft && (
            <div>
              <label>
                场景 JSON{' '}
                <textarea rows={12} value={draft} disabled={locked} onChange={(e) => setDraft(e.target.value)} />
              </label>
              <small>组件名精确匹配；* 表示其他组件。fields 为每卡必填字段，ruleKeys 为必须引用的规则键。</small>
              <button type="button" disabled={locked} onClick={() => save(draft)}>
                校验并保存
              </button>
              <button type="button" onClick={() => setDraft('')}>
                取消编辑
              </button>
            </div>
          )}
        </details>
      </details>
      {notice && <p role="status">{notice}</p>}
    </div>
  )
}
