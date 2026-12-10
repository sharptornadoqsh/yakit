import { useRef, useState } from 'react'
import { getLibraryGraph } from './engineAdapter'
import type { LibraryGraph } from './industrialServices'

function positions(graph: LibraryGraph) {
  const levels = new Map<string, number>(),
    first = graph.nodes[0]?.id
  if (first) levels.set(first, 0)
  const queue = first ? [first] : []
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]
    for (const e of graph.edges) {
      const next = e.from === id ? e.to : e.to === id ? e.from : ''
      if (next && !levels.has(next)) {
        levels.set(next, (levels.get(id) ?? 0) + 1)
        queue.push(next)
      }
    }
  }
  const groups = new Map<number, string[]>()
  for (const n of graph.nodes) {
    const depth = Math.min(3, levels.get(n.id) ?? 1)
    groups.set(depth, [...(groups.get(depth) || []), n.id])
  }
  const cols = [...groups].sort((a, b) => a[0] - b[0]),
    height = Math.max(170, ...cols.map((c) => 64 * c[1].length + 28))
  const points = new Map<string, { x: number; y: number }>()
  cols.forEach(([, ids], i) =>
    ids.forEach((id, j) => points.set(id, { x: 84 + i * 210, y: ((j + 1) * height) / (ids.length + 1) })),
  )
  return { points, width: Math.max(360, cols.length * 210), height }
}
function download(content: string, type: string, file: string) {
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([content], { type }))
  link.href = url
  link.download = file
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
export default function KnowledgeGraph({
  libraryId,
  selectedId,
  selectedIds,
}: {
  libraryId: string
  selectedId?: string
  selectedIds?: string[]
}) {
  const [depth, setDepth] = useState(1)
  const [status, setStatus] = useState('')
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<{ key: string; graph: LibraryGraph }>()
  const svg = useRef<SVGSVGElement>(null)
  const starts = selectedIds?.length ? selectedIds : selectedId ? [selectedId] : []
  const key = JSON.stringify([libraryId, starts, depth])
  const graph = result?.key === key ? result.graph : undefined
  const layout = graph ? positions(graph) : null
  async function load() {
    setRunning(true)
    setStatus('')
    try {
      const g = await getLibraryGraph(libraryId, starts, depth)
      setResult({ key, graph: g })
      if (!g.nodes.length) setStatus('所选知识库还没有实体关系。')
    } catch (e) {
      setResult(undefined)
      setStatus(e instanceof Error ? e.message : String(e))
    } finally {
      setRunning(false)
    }
  }
  return (
    <details>
      <summary>实体关系图谱</summary>
      <p>仅查询当前库。{starts.length ? '已选择 ' + starts.length + ' 个起点实体。' : '未选实体时从本库首项开始。'}</p>
      <label>
        关系深度{' '}
        <select aria-label="关系深度" value={depth} onChange={(e) => setDepth(Number(e.target.value))}>
          <option value={1}>1 层</option>
          <option value={2}>2 层</option>
        </select>
      </label>{' '}
      <button type="button" disabled={!libraryId || running} onClick={() => void load()}>
        {running ? '正在查询…' : '生成关系图谱'}
      </button>
      <p role="status">{status}</p>
      {graph && graph.nodes.length > 0 && layout && (
        <>
          <p>
            {graph.nodes.length} 个实体 · {graph.edges.length} 条关系
            {graph.truncated ? ' · 已限制画布规模，请缩小深度' : ''}
          </p>
          <div style={{ maxHeight: 360, overflow: 'auto', border: '1px solid #dce3ef', borderRadius: 6 }}>
            <svg
              ref={svg}
              xmlns="http://www.w3.org/2000/svg"
              aria-label="当前知识库的实体关系图"
              role="img"
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              style={{ display: 'block', width: '100%', minWidth: 300, background: 'white' }}
            >
              <defs>
                <marker
                  id="industrial-graph-arrow"
                  viewBox="0 0 10 10"
                  markerWidth="6"
                  markerHeight="6"
                  refX="9"
                  refY="5"
                  orient="auto"
                >
                  <path d="M0,0 L10,5 L0,10 Z" fill="#7492bf" />
                </marker>
              </defs>
              {graph.edges.map((e, i) => {
                const a = layout.points.get(e.from),
                  b = layout.points.get(e.to)
                if (!a || !b) return null
                const length = Math.hypot(b.x - a.x, b.y - a.y) || 1
                return (
                  <line
                    key={i}
                    x1={a.x}
                    y1={a.y}
                    x2={b.x - (18 * (b.x - a.x)) / length}
                    y2={b.y - (18 * (b.y - a.y)) / length}
                    stroke="#7492bf"
                    strokeWidth="1.6"
                    markerEnd="url(#industrial-graph-arrow)"
                  >
                    <title>{e.label}</title>
                  </line>
                )
              })}
              {graph.nodes.map((n) => {
                const p = layout.points.get(n.id)!
                return (
                  <g key={n.id}>
                    <title>
                      {n.label} · {n.type}
                    </title>
                    <circle cx={p.x} cy={p.y} r={7} fill="#487ac5" />
                    <text x={p.x} y={p.y + 19} textAnchor="middle" fontFamily="sans-serif" fontSize={11} fill="#273750">
                      {n.label.length > 14 ? n.label.slice(0, 14) + '…' : n.label}
                    </text>
                  </g>
                )
              })}
            </svg>
          </div>
          <button
            type="button"
            onClick={() => {
              if (svg.current)
                download(new XMLSerializer().serializeToString(svg.current), 'image/svg+xml', '实体关系.svg')
            }}
          >
            导出 SVG
          </button>{' '}
          <button
            type="button"
            onClick={() =>
              download(
                'digraph relationships {\n' +
                  [
                    ...graph.nodes.map((n) => JSON.stringify(n.id) + ' [label=' + JSON.stringify(n.label) + '];'),
                    ...graph.edges.map(
                      (e) =>
                        JSON.stringify(e.from) +
                        ' -> ' +
                        JSON.stringify(e.to) +
                        ' [label=' +
                        JSON.stringify(e.label) +
                        '];',
                    ),
                  ].join('\n') +
                  '\n}',
                'text/plain;charset=utf-8',
                '实体关系.dot',
              )
            }
          >
            导出图谱代码
          </button>
          <details>
            <summary>关系列表</summary>
            <ul>
              {graph.edges.map((e, i) => (
                <li key={i}>
                  {graph.nodes.find((n) => n.id === e.from)?.label} → {e.label} →{' '}
                  {graph.nodes.find((n) => n.id === e.to)?.label}
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </details>
  )
}
