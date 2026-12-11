import JSZip from 'jszip'
import { routeIssue, type CardRecord } from './cardRecords'
import { isRod, rodFields } from './rodEvidence'
import { hardnessIssue, minutes } from './rodOperation'
import { previewVector, readVector } from './rodSketch'
import templateUrl from './assets/rod-process-card.xlsx?url&inline'

const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships'
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types'
const XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing'
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const parse = (text: string) => {
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  if (doc.querySelector('parsererror')) throw new Error('卡面模板 XML 不完整。')
  return doc
}
const tags = (n: Document | Element, name: string) => Array.from(n.getElementsByTagNameNS('*', name))
const encode = (doc: Document) => new XMLSerializer().serializeToString(doc)
function add(parent: Element, ns: string, tag: string, attrs: Record<string, string>) {
  const el = parent.ownerDocument.createElementNS(ns, tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  parent.appendChild(el)
  return el
}
const ref = (addr: string, offset: number) => addr.replace(/\d+/g, (x) => String(Number(x) + offset))

function wrap(value: string, limit: number) {
  return value.split(/\r?\n/).flatMap((line) => {
    const result: string[] = []
    let part = '',
      width = 0
    for (const c of line) {
      const w = c.codePointAt(0)! > 255 ? 2 : 1
      if (width + w > limit) {
        result.push(part)
        part = ''
        width = 0
      }
      width += w
      part += c
    }
    result.push(part)
    return result
  })
}
export async function buildRodWorkbook(record: CardRecord, template: Uint8Array, preview = previewVector) {
  const order = record.operationOrder || []
  const problem = routeIssue(order, record.rules)
  if (!isRod(record.part.name, record.kind) || problem || !record.rules.some((r) => r.role === 'format' && r.enabled))
    throw new Error(problem || '缺少本件机加工卡的版式依据。')
  const field = (key: string) => record.facts[key]?.value?.trim() || ''
  if (!rodFields.every((k) => field(k))) throw new Error('本件字段未核定。')
  const heat = hardnessIssue(record.rules, field('调质硬度'))
  if (heat) throw new Error(heat)
  const zip = await JSZip.loadAsync(template)
  const xml = async (path: string) => parse(await zip.file(path)!.async('string'))
  const sp = 'xl/worksheets/sheet1.xml',
    wp = 'xl/workbook.xml',
    cp = '[Content_Types].xml'
  const sheet = await xml(sp),
    wb = await xml(wp),
    types = await xml(cp)
  const sheetData = tags(sheet, 'sheetData')[0],
    merges = tags(sheet, 'mergeCells')[0],
    breaks = tags(sheet, 'rowBreaks')[0]
  const rows = tags(sheetData, 'row'),
    templateMerges = tags(merges, 'mergeCell').map((m) => m.getAttribute('ref')!)
  sheetData.replaceChildren()
  merges.replaceChildren()
  breaks.replaceChildren()
  const cells = new Map<string, Element>()
  let page = -1,
    row = 13,
    images = 0
  function put(addr: string, value: string | number | undefined) {
    if (value === undefined || value === '') return
    const target = cells.get(ref(addr, page * 39))
    if (!target) throw new Error('版式缺少单元格：' + addr)
    target.replaceChildren()
    if (typeof value === 'number') {
      target.setAttribute('t', 'n')
      add(target, S, 'v', {}).textContent = String(value)
    } else {
      target.setAttribute('t', 'inlineStr')
      const t = add(add(target, S, 'is', {}), S, 't', {})
      t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
      t.textContent = value
    }
  }
  function newPage() {
    page++
    row = 13
    for (const orig of rows) {
      const clone = orig.cloneNode(true) as Element
      clone.setAttribute('r', String(Number(orig.getAttribute('r')) + page * 39))
      for (const c of tags(clone, 'c')) {
        const addr = ref(c.getAttribute('r')!, page * 39)
        c.setAttribute('r', addr)
        cells.set(addr, c)
      }
      sheetData.appendChild(clone)
    }
    for (const range of templateMerges) add(merges, S, 'mergeCell', { ref: ref(range, page * 39) })
    put('A1', field('编制单位'))
    put('AH1', field('drawingNumber') || record.part.drawingNumber)
    put('AH4', field('name') || record.part.name)
    put('Y1', field('产品型号'))
    put('Y3', field('订单识别号'))
    put('Y5', field('产品名称'))
    put('E7', field('材料牌号'))
    put('K7', field('毛坯种类'))
    put('R7', field('毛坯外形尺寸') || field('下料直径') + ' × ' + field('下料长度'))
    put('Y7', field('切头'))
    put('AA7', field('夹头'))
    put('AF7', field('毛坯可制件数'))
    put('AJ7', field('每台件数'))
    put('AM7', field('成品单重'))
    put('S10', field('工时编号'))
    put('Y10', field('熔覆面积'))
    put('AD10', field('电镀体积'))
    put('AK10', field('熔铜面积'))
    put('AL34', page + 1)
  }
  const drawing = parse('<xdr:wsDr xmlns:xdr="' + XDR + '" xmlns:a="' + A + '" xmlns:r="' + R + '"/>')
  const rels = parse('<Relationships xmlns="' + PKG + '"/>')
  newPage()
  for (const key of order) {
    const rule = record.rules.find((r) => r.role === 'process' && r.ruleKey === key)!
    const op = rule.operation
    if (!op?.name || !rule.enabled) throw new Error('工序尚未核定：' + key)
    const cols: [string, string[]][] = [
      ['B', wrap(op.name, 9)],
      ['F', wrap(rule.quote, 60)],
      ['Z', wrap(op.equipment || '', 10)],
      ['AC', wrap(op.tool || '', 10)],
      ['AE', wrap(op.spec || '', 9)],
      ['AH', wrap(op.fixture || '', 5)],
    ]
    const lines = Math.max(...cols.map(([, v]) => v.length))
    const image = rule.sketch?.mode === 'required' ? rule.image : undefined
    if (rule.sketch?.mode === 'required' && !image) throw new Error('缺少已核定工序图：' + key)
    const svg = image ? readVector(image) : undefined
    const view = image ? await preview(image) : undefined
    const h = view ? Math.min(250, (700 * view.height) / view.width) : 0,
      w = view ? (h * view.width) / view.height : 0
    const imageRows = view ? Math.ceil((h + 8) / 18) : 0,
      count = lines + imageRows
    if (count > 21) throw new Error('工序 ' + key + ' 的图文超出整页，请核对原文段落或图幅后再导出。')
    if (row + count > 34) newPage()
    put('A' + row, Number(key))
    for (const [col, values] of cols) values.forEach((v, i) => put(col + (row + i), v))
    put('AJ' + row, minutes(op.machine))
    put('AK' + row, minutes(op.labor))
    put('AL' + row, op.outside?.trim() === '1' ? 1 : op.outside)
    if (view && svg) {
      const n = ++images
      zip.file('xl/media/rod' + n + '.svg', svg)
      zip.file('xl/media/rod' + n + '.png', view.png.slice(view.png.indexOf(',') + 1), { base64: true })
      for (const ext of ['png', 'svg'])
        add(rels.documentElement, PKG, 'Relationship', {
          Id: 'r' + n + ext,
          Type: R + '/image',
          Target: '../media/rod' + n + '.' + ext,
        })
      const cx = Math.round(w * 9525),
        cy = Math.round(h * 9525)
      const frag = parse(
        '<xdr:oneCellAnchor xmlns:xdr="' +
          XDR +
          '" xmlns:a="' +
          A +
          '" xmlns:r="' +
          R +
          '"><xdr:from><xdr:col>5</xdr:col><xdr:colOff>19050</xdr:colOff><xdr:row>' +
          (page * 39 + row + lines - 1) +
          '</xdr:row><xdr:rowOff>19050</xdr:rowOff></xdr:from><xdr:ext cx="' +
          cx +
          '" cy="' +
          cy +
          '"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="' +
          n +
          '" name="工序图 ' +
          key +
          '"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="r' +
          n +
          'png"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="r' +
          n +
          'svg"/></a:ext></a:extLst></a:blip><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' +
          cx +
          '" cy="' +
          cy +
          '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>',
      )
      drawing.documentElement.appendChild(drawing.importNode(frag.documentElement, true))
    }
    row += count + 1
  }
  const pages = page + 1
  for (page = 0; page < pages; page++) {
    put('AL37', pages)
    if (page + 1 < pages) add(breaks, S, 'brk', { id: String((page + 1) * 39), max: '16383', man: '1' })
  }
  breaks.setAttribute('count', String(pages - 1))
  breaks.setAttribute('manualBreakCount', String(pages - 1))
  if (pages === 1) breaks.remove()
  merges.setAttribute('count', String(templateMerges.length * pages))
  tags(sheet, 'dimension')[0].setAttribute('ref', 'A1:AM' + pages * 39)
  const area = tags(wb, 'definedName').find((n) => n.getAttribute('name') === '_xlnm.Print_Area')!
  area.textContent = "'工艺卡'!$A$1:$AM$" + pages * 39
  if (images) {
    for (const [Extension, ContentType] of [
      ['png', 'image/png'],
      ['svg', 'image/svg+xml'],
    ])
      add(types.documentElement, CT, 'Default', { Extension, ContentType })
    add(types.documentElement, CT, 'Override', {
      PartName: '/xl/drawings/drawing1.xml',
      ContentType: 'application/vnd.openxmlformats-officedocument.drawing+xml',
    })
    add(sheet.documentElement, S, 'drawing', {}).setAttributeNS(R, 'r:id', 'rIdDrawing')
    zip.file(
      'xl/worksheets/_rels/sheet1.xml.rels',
      '<Relationships xmlns="' +
        PKG +
        '"><Relationship Id="rIdDrawing" Type="' +
        R +
        '/drawing" Target="../drawings/drawing1.xml"/></Relationships>',
    )
    zip.file('xl/drawings/drawing1.xml', encode(drawing))
    zip.file('xl/drawings/_rels/drawing1.xml.rels', encode(rels))
  }
  zip.file(sp, encode(sheet))
  zip.file(wp, encode(wb))
  zip.file(cp, encode(types))
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}

export async function downloadRodWorkbook(record: CardRecord, recheck: () => Promise<void>) {
  const response = await fetch(templateUrl)
  if (!response.ok) throw new Error('未读到内置空白卡版式。')
  const bytes = await buildRodWorkbook(record, new Uint8Array(await response.arrayBuffer()))
  await recheck()
  const { saveAs } = await import('file-saver')
  const file = (record.facts.drawingNumber?.value || record.part.drawingNumber).replace(/[\\/:*?"<>|]/g, '_')
  saveAs(
    new Blob([new Uint8Array(bytes).buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    file + '-活塞杆工艺卡.xlsx',
  )
}
