export interface RodOperation {
  name: string
  equipment?: string
  tool?: string
  spec?: string
  fixture?: string
  machine?: string
  labor?: string
  outside?: string
  drawingCheck?: string
}

export function minutes(value?: string) {
  const match = value?.trim().match(/^(\d+(?:\.\d+)?)\s*(min|分(?:钟)?|h|小时|s|秒)(?:\s*\/\s*件)?$/i)
  if (!match) return undefined
  const n = Number(match[1]) * (/^(?:h|小时)$/i.test(match[2]) ? 60 : /^(?:s|秒)$/i.test(match[2]) ? 1 / 60 : 1)
  return Number.isFinite(n) ? Math.round((n + Number.EPSILON) * 10) / 10 : undefined
}

export function rodOperationIssue(op: RodOperation | undefined, text: string, timed: boolean, excerpt: string) {
  if (!op?.name.trim()) return '请从本序依据登记工序名称。'
  for (const value of [op.name, op.equipment, op.tool, op.spec, op.fixture]) {
    if (value?.trim() && !text.includes(value.trim())) return '工序名称、设备、工具或工装与本序依据不符：' + value
  }
  if (!timed) return [op.machine, op.labor, op.outside].some((v) => v?.trim()) ? '不适用工时的工序应留空定额。' : ''
  if (![op.machine, op.labor, op.outside].some((v) => v?.trim()))
    return '请按本件核定记录分别填写机器、人工、外协，不以合计代填。'
  for (const [key, label] of [
    ['machine', '机器'],
    ['labor', '人工'],
    ['outside', '外协'],
  ] as const) {
    const value = op[key]?.trim()
    if (!value) continue
    const valid =
      key === 'outside'
        ? /^(?:1|\d+(?:\.\d+)?\s*(?:m|dm²|dm2|件|min|分钟)(?:\s*\/\s*件)?)$/i.test(value)
        : minutes(value) !== undefined
    const literal = value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*')
    if (
      !valid ||
      !new RegExp(
        label + '(?:工时|时间|标记|工程量|长度|面积)?\\s*[：:=|]?\\s*' + literal + '(?![.\\da-zA-Z²]|\\s*[/／~～–至-])',
        'i',
      ).test(excerpt)
    )
      return label + '栏需要能在该栏原文定位的数值与单位；外协工程量不换算成分钟。'
  }
  return ''
}

export function hardnessIssue(rules: { operation?: RodOperation; quote: string }[], value: string) {
  const ranges = (s: string) =>
    [
      ...s
        .normalize('NFKC')
        .toUpperCase()
        .matchAll(
          /(?:(HBW?|HRC|HV)\s*(\d+(?:\.\d+)?)\s*[-~–至]\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*[-~–至]\s*(\d+(?:\.\d+)?)\s*(HBW?|HRC|HV))/g,
        ),
    ].map((m) => [m[1] || m[6], m[2] || m[4], m[3] || m[5]].join(':'))
  const expected = ranges(value)
  for (const r of rules.filter((x) => x.operation?.name.includes('调质'))) {
    const actual = ranges(r.quote)
    if (actual.some((n) => !expected.includes(n)))
      return '调质工序正文与已核定硬度不一致，请复核本件图纸、适用的工艺正文或变更依据。'
  }
  return ''
}
