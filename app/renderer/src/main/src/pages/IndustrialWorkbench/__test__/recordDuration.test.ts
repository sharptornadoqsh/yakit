import { expect, it } from 'vitest'
import { reviewError, type ReviewedRule } from '../cardRecords'

function check(quote: string, value: string) {
  const entry = { libraryId: 'A', id: '1', title: '核定工时', text: quote + '。本项免附图。' }
  const rule: ReviewedRule = {
    libraryId: 'A',
    entryId: '1',
    documentId: '工时记录',
    location: '表一',
    version: 'A',
    ruleKey: '10',
    partName: '样件',
    drawingNumber: 'DEMO',
    drawingRevision: 'B',
    cardKind: 'machining',
    enabled: true,
    role: 'process',
    quote,
    time: { mode: 'required', value, excerpt: quote },
    sketch: { mode: 'not_applicable', excerpt: '本项免附图。' },
  }
  return reviewError(rule, entry)
}

it('核定工时须是完整原始数值、单位和计量基准，而不是长数值的一部分', () => {
  expect(check('核定工时：15 分钟/件', '15 分钟/件')).toBe('')
  expect(check('核定工时：15 分钟/件', '5 分钟/件')).not.toBe('')
  expect(check('核定工时：15 分钟/件', '15 分钟')).not.toBe('')
  expect(check('核定工时：0.5 h', '5 h')).not.toBe('')
  expect(check('参考值为 8 min/批', '8 min')).not.toBe('')
  expect(check('定额为 10min', '10 min')).toBe('')
})
it('不以区间端点或上限代替核定值', () => {
  for (const quote of ['区间：3–5 min', '区间：3 min 至 5 min', '上限：<=5 min', '不超过 5 min']) {
    expect(check(quote, '5 min')).not.toBe('')
  }
  expect(check('区间：5 min 至 7 min', '5 min')).not.toBe('')
})
