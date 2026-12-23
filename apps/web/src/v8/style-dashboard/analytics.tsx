'use client'
import { ArrowRight } from 'lucide-react'
import Link from 'next/link'
import { DetailColumns } from '@/components/templates/detail-columns'
import { DetailContent } from '@/components/shared/detail-content'
import Card from '@/components/shared/card'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import DeltaChip from '@/components/shared/delta-chip'
import HelpTip from '@/components/shared/help-tip'
import { GridTable, GridHeadRow, GridRow, GridCell } from '@/components/shared/grid-table'
import ListState, { ListEmptyMessage } from '@/components/shared/list-state'
import { RowMenu } from '@/components/shared/row-actions'
import SegmentedControl from '@/components/shared/segmented'
import StatusBadge from '@/components/shared/status-badge'
import type { StyleAnalytics } from './model'
import { SideCard } from './parts'
import styles from './style-dashboard.module.css'

/*
 * 「分析」のタブ（KcRVI 飲食・hqQLV サロン・UTxFu 面談・tMIuZ 教室）。
 * 小タブ → 数のカード 6 → 日ごとのグラフ（この期間と前の期間）→ 切り口の表｜右：内訳のカード。
 * 売上（料金×確定数）と入金額（オンライン）は別の数。「出せない」は 0 と別。
 */
export function StyleAnalyticsView({ data, error, onTab, onRetry, onRowOpen, fullWidthKpis = false }: {
  fullWidthKpis?: boolean
  data: StyleAnalytics | null
  error: boolean
  onTab: (tab: string) => void
  onRetry: () => void
  onRowOpen: (id: string) => void
}) {
  if (error) return <ListState kind="error" density="compact" title="分析を読み込めませんでした" onRetry={onRetry} />
  if (!data) return <ListState kind="loading" />
  const { chart, table } = data
  const controls = (<SegmentedControl aria-label="分析の切り口" appearance="track" size="small" fit="content" value={data.tab} onChange={onTab} options={data.tabs.map((t) => ({ value: t.id, label: t.label }))} />)
  const metrics = (data.availability ? <ListState kind={data.availability.kind === 'forbidden' ? 'forbidden' : 'empty'} title={data.availability.description} description="ほかの分析の切り口は、上の切り替えから確認できます。" /> : <KpiBand maxColumns={3}>
          {data.cards.map((c) => (
            <KpiCard key={c.id} presentation="band" aria-label={c.title} title={c.title} icon={null}
              value={null} valueText={c.valueText} valueTextWithUnit unit={c.unit ?? ''}
              help={c.help} helpDisplay="question" detail={data.tab==='checkout'&&c.delta?<DeltaChip tone={c.delta.tone}>{c.delta.text}</DeltaChip>:c.detail??''}
              delta={data.tab!=='checkout' && c.delta && c.valueText !== '—' ? <DeltaChip tone={c.delta.tone}>{c.delta.text}</DeltaChip> : undefined} />
          ))}
        </KpiBand>)
  const columns = (
    <DetailColumns variant="style-dashboard" asideLabel="内訳" expanded={data.tab!=='checkout'} showToggle={false} onExpandedChange={() => {}} aside={data.tab==='checkout'?null:<>
        {data.side.map((card) => (
          <SideCard key={card.id} card={{ ...card, rows: card.bars || card.split ? [] : card.rows }} canWrite={false}>
            {card.split ? <span className={styles.split}><i style={{ inlineSize: `${Math.round(card.split.ratio * 100)}%` }} /></span> : null}
            {card.split ? card.rows.map((row) => <span key={row.label} className={styles.sideRow}><span className={styles.sideLabel}>{row.label}</span><span className={styles.grow} /><strong className={styles.sideValue}>{row.value}</strong></span>) : null}
            {card.bars?.map((b) => (
              <span key={b.label} className={styles.barRow}><span className={styles.sideRow}><span className={styles.sideLabel}>{b.label}</span><span className={styles.grow} /><strong className={styles.sideValue}>{b.value}</strong></span><span className={styles.split}><i style={{ inlineSize: `${Math.round(b.ratio * 100)}%` }} /></span></span>
            ))}
            {card.note ? <p className={styles.cardNote}>{card.note}</p> : null}
          </SideCard>
        ))}
      </>}>
        {!fullWidthKpis ? <>{controls}{metrics}</> : null}
        {!data.availability && (chart ? <Card className={styles.chartCard} contentPadding="var(--polish-space-card)" gap="var(--polish-space-field)" aria-label={chart.title}>
          <h3 className={styles.sectionTitle}>{chart.title}<HelpTip label={`${chart.title}の説明`}>{chart.help}</HelpTip></h3>
          <span className={styles.calLegend}><i data-k="now" />この期間{chart.points.some((p) => p.prev !== null) ? <><i data-k="prev" />前の期間</> : null}</span>
          {chart.emptyMessage ? <ListEmptyMessage>{chart.emptyMessage}</ListEmptyMessage> : <div className={styles.pairChart} role="img" aria-label={`${chart.title}のグラフ`}>
            <div className={styles.pairTicks}>{chart.ticks.map((t) => <span key={t}>{t}</span>)}</div>
            <div className={styles.pairPlot}>
              {chart.points.map((p) => (
                <span key={p.label} className={styles.pairGroup} title={`${p.label}：この期間 ${p.now ?? '未取得'}${p.previousLabel ? `・比較期間 ${p.previousLabel}：${p.prev ?? '未取得'}` : ''}`}>
                  {p.prev !== null ? <i data-k="prev" style={{ blockSize: `${Math.round((p.prev / chart.max) * 100)}%` }} /> : null}
                  {p.now !== null ? <i data-k="now" style={{ blockSize: `${Math.round((p.now / chart.max) * 100)}%` }} /> : null}
                </span>
              ))}
            </div>
            <div className={styles.pairAxis}>{chart.axis.map((a) => <span key={a}>{a}</span>)}</div>
          </div>}
        </Card> : <ListEmptyMessage>日別の支払いグラフは、この画面ではまだ取得していません。</ListEmptyMessage>)}
        {!data.availability && data.tab!=='checkout' && (table ? <Card className={styles.chartCard} contentPadding="var(--polish-space-card)" gap="var(--polish-space-field)" aria-label={table.title}>
          <h3 className={styles.sectionTitle}>{table.title}<HelpTip label={`${table.title}の説明`}>{table.help}</HelpTip><span className={styles.grow} />{table.link ? <Link className={styles.sideLink} href={table.link.href}>{table.link.label}<ArrowRight size={16} aria-hidden="true" /></Link> : null}</h3>
          <GridTable label={table.title} presentation="metrics" framed={false} design={{
            columns: `minmax(0, 1fr) repeat(${table.columns.length - 1}, auto) auto`,
            gap: 'var(--sd-analytics-table-gap, var(--polish-space-field))', rowPadding: 'var(--polish-space-card)',
            rowHeight: 'var(--tpl-sd-row-h)', headHeight: 'var(--tpl-sd-head-h)', fontSize: 'var(--text-body)',
          }}>
            <GridHeadRow>
              <GridCell role="columnheader">{table.columns[0]?.label}</GridCell>
              {table.columns.slice(1).map((c) => <GridCell key={c.label} role="columnheader" align={c.align}>{c.label}</GridCell>)}
              <GridCell aria-hidden="true" />
            </GridHeadRow>
            {table.rows.map((r) => (
              <GridRow key={r.id}>
                <GridCell><strong className={styles.cellStrong} data-analytics-row-name="">{r.name}</strong><span className={styles.cellSub}>{r.sub}</span></GridCell>
                {r.cells.map((c, i) => (
                  <GridCell key={i} align={table.columns[i + 1]?.align}>
                    {c.badge ? <span><StatusBadge tone={c.badge.tone}>{c.badge.label}</StatusBadge></span> : <span className={styles.cellText}>{c.text}</span>}
                    {c.note ? <span className={styles.cellSub}>{c.note}</span> : null}
                  </GridCell>
                ))}
                <GridCell align="right"><RowMenu appearance="box" size="row" label={`${r.name}の操作`} items={[{ id: 'open', label: '内訳を開く', onSelect: () => onRowOpen(r.id) }]} /></GridCell>
              </GridRow>
            ))}
          </GridTable>
          {table.note ? <p className={styles.listNote}>{table.note}</p> : null}
        </Card> : <ListEmptyMessage>期間内の支払い明細は、この画面ではまだ取得していません。</ListEmptyMessage>)}
    </DetailColumns>
  )
  return fullWidthKpis ? <DetailContent>{controls}{metrics}{columns}</DetailContent> : columns
}
