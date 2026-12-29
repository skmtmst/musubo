import { useCallback, useEffect, useState } from 'react'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListState from '@/components/shared/list-state'
import SectionHeader from '@/components/shared/section-header'
import Select from '@/components/shared/select'
import { DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { lineDeliveryApi, keepTarget, lineKept, type ProfitOrder } from '@/lib/api/helpers/line-delivery'
import { useNarrowViewport } from '@/lib/use-narrow-viewport'
import { yen } from './prices'
import styles from './line.module.css'

const signed = (value: number) => `${value > 0 ? '+' : ''}${yen(value)}`
const sum = <T,>(rows: T[], pick: (row: T) => number) => rows.reduce((total, row) => total + pick(row), 0)
/** 直近12か月。日本の時刻で数える。 */
export function profitMonths(now: Date): Array<{ value: string; label: string }> {
  const [year, month] = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit' }).format(now).split('-').map(Number)
  return Array.from({ length: 12 }, (_, back) => { const at = new Date(Date.UTC(year!, month! - 1 - back, 1)); return { value: at.toISOString().slice(0, 7), label: `${at.getUTCFullYear()}年${at.getUTCMonth() + 1}月` } })
}
const day = (at: string) => new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(at))

/** デリバリー › 利益。LINE の注文で、かかった費用と手元に残った額を1件ずつ見る。 */
export default function LineProfit({ accountId }: { accountId: string }) {
  const [months] = useState(() => profitMonths(new Date()))
  const [month, setMonth] = useState(months[0]!.value)
  const [orders, setOrders] = useState<ProfitOrder[] | null>(null)
  const [failed, setFailed] = useState(false)
  const narrow = useNarrowViewport(767)
  const load = useCallback(async () => {
    setFailed(false); setOrders(null)
    try { setOrders((await lineDeliveryApi.profit(accountId, month)).data.orders) } catch { setFailed(true) }
  }, [accountId, month])
  useEffect(() => { void load() }, [load])
  const picker = <div className={styles.fields}><Select aria-label="月" label="月" value={month} onChange={setMonth} options={months} /></div>
  if (failed) return <>{picker}<ListState kind="error" title="利益を表示できませんでした" onRetry={() => load()} /></>
  if (!orders) return <>{picker}<ListState kind="loading" title="利益を計算しています" /></>
  if (orders.length === 0) return <>{picker}<ListState kind="empty" title="この月の LINE の注文はありません" description="届け終えた注文から数えます。" /></>

  const target = (order: ProfitOrder) => keepTarget(order.shopPrice, order)
  const spent = (order: ProfitOrder) => order.courierCost + order.cardFee + order.musuboFee
  const over = (order: ProfitOrder) => signed(lineKept(order) - target(order))
  const kept = sum(orders, lineKept)
  const costs = sum(orders, spent)
  const gap = kept - sum(orders, target)
  const lines: Array<[string, number]> = [
    ['商品の代金', sum(orders, (row) => row.items)],
    ['お客さまの配達料', sum(orders, (row) => row.customerFee)],
    ['配達の料金（Uber Direct）', -sum(orders, (row) => row.courierCost)],
    ['カード決済の手数料', -sum(orders, (row) => row.cardFee)],
    ['musubo の利用料', -sum(orders, (row) => row.musuboFee)],
  ]
  return <>
    {picker}
    <KpiBand aria-label="利益のまとめ">
      <KpiCard title="手元に残った額" icon={null} value={null} unit="" valueText={yen(kept)} detail={`1件あたり ${yen(Math.round(kept / orders.length))}`} />
      <KpiCard title="残したい額との差" icon={null} value={null} unit="" valueText={signed(gap)} detail="設定で決めた割合で計算" />
      <KpiCard title="かかった費用" icon={null} value={null} unit="" valueText={yen(costs)} detail="配達・カード・利用料" />
      <KpiCard title="LINE の注文" icon={null} value={orders.length} unit="件" detail="届け終えた注文" />
    </KpiBand>
    <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
      <SectionHeader title="内わけ" actions={<Button size="compact" href="/restaurant-test/delivery?view=settings">残したい額を変える</Button>} />
      <table className={styles.compare}>
        <thead className="sr-only"><tr><th scope="col">項目</th><th scope="col">金額</th></tr></thead>
        <tbody>{lines.map(([label, value]) => <tr key={label}><th scope="row">{label}</th><td>{yen(value)}</td></tr>)}</tbody>
        <tfoot><tr><th scope="row">手元に残った額</th><td>{yen(kept)}</td></tr></tfoot>
      </table>
      <p className={styles.text}>注文ごとの実際の数字です。材料費は入れていません。</p>
    </Card>
    <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
      <SectionHeader title="1件ごと" />
      {narrow ? <ul className={styles.rows}>{orders.map((order) => <li key={order.id} className={styles.row}><span className={styles.words}>{order.summary}<small>{day(order.at)}・{order.orderNumber}</small><small>残したい額との差 {over(order)}</small></span><strong className={styles.gain}>{yen(lineKept(order))}</strong></li>)}</ul>
        : <DataTable columnSizing="content" label="1件ごと"><thead><TableHeadRow><Th>日時</Th><Th>注文番号</Th><Th grow>注文内容</Th><Th align="right">商品の代金</Th><Th align="right">お客さまの配達料</Th><Th align="right">かかった費用</Th><Th align="right">手元に残った額</Th><Th align="right">残したい額との差</Th></TableHeadRow></thead>
          <tbody>{orders.map((order) => <Tr key={order.id}><Td>{day(order.at)}</Td><Td>{order.orderNumber}</Td><Td grow>{order.summary}</Td><Td align="right">{yen(order.items)}</Td><Td align="right">{yen(order.customerFee)}</Td><Td align="right">{yen(spent(order))}</Td><Td align="right"><strong>{yen(lineKept(order))}</strong></Td><Td align="right">{over(order)}</Td></Tr>)}</tbody></DataTable>}
    </Card>
  </>
}
