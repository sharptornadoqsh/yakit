import type { CardRecord } from './cardRecords'
import { cardLabel } from './FactDialog'
import styles from './IndustrialWorkbench.module.scss'

export default function CardSheet({ record }: { record: CardRecord }) {
  const { kind, part, rules, facts } = record
  const operations = rules.filter((rule) => rule.role === 'process')
  const process = (record.operationOrder || [...new Set(operations.map((r) => r.ruleKey))]).flatMap((key) =>
    operations.filter((r) => r.ruleKey === key).slice(0, 1),
  )
  return (
    <article className={styles.sheet}>
      <p>工控工艺卡 · 待工程审核</p>
      <h1>
        {part.name} · {cardLabel[kind]}
      </h1>
      <p>
        图号：{part.drawingNumber} · 修订：{facts.drawingRevision?.value || part.drawingRevision} · 图纸出处：
        {part.source}
      </p>
      <p>
        生成时间：{new Date(record.createdAt).toLocaleString('zh-CN')} · 制品编号：{record.id}
      </p>
      {Object.keys(facts).length > 0 && (
        <>
          <h3>核对事实</h3>
          <ul>
            {Object.entries(facts).map(([key, fact]) => (
              <li key={key}>
                {key === 'drawingRevision' ? '图纸修订' : key}：{fact.value}（{fact.source}）
              </li>
            ))}
          </ul>
        </>
      )}
      <h3>工序与要求</h3>
      <table>
        <thead>
          <tr>
            <th>序号</th>
            <th>适用工序原文</th>
            <th>核定工时或不适用依据</th>
            <th>图样或不适用依据</th>
          </tr>
        </thead>
        <tbody>
          {process.map((rule, index) => (
            <tr key={index}>
              <td>{rule.ruleKey}</td>
              <td>{rule.quote}</td>
              <td>
                {rule.time?.mode === 'not_applicable' ? '不适用：' : ''}
                {rule.time?.value && <strong>{rule.time.value} · </strong>}
                {rule.time?.excerpt}
              </td>
              <td>
                {rule.sketch?.mode === 'not_applicable' ? '不适用：' : ''}
                {rule.sketch?.excerpt}
                {rule.sketch?.mode === 'required' && rule.image && (
                  <img alt={'工序图 ' + rule.ruleKey} src={rule.image} style={{ maxWidth: '100%', maxHeight: 240 }} />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>依据索引</h3>
      <ol>
        {rules.map((rule, i) => (
          <li key={i}>
            {rule.role === 'format' ? '格式' : '工艺'} · {rule.documentId}（{rule.version}） · {rule.location} · 库{' '}
            {rule.libraryId} / 条目 {rule.entryId}
            <br />
            {rule.quote}
            {[rule.time?.reference, rule.sketch?.reference]
              .filter((ref) => !!ref)
              .map((ref, i) => (
                <p key={i}>
                  补充依据：{ref!.documentId}（{ref!.version}） · {ref!.location} · 库 {rule.libraryId} / 条目{' '}
                  {ref!.entryId}
                </p>
              ))}
          </li>
        ))}
      </ol>
    </article>
  )
}
