import { useCallback, useEffect, useState } from 'react'
import Card from '@/components/shared/card'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListState from '@/components/shared/list-state'
import SectionHeader from '@/components/shared/section-header'
import Select from '@/components/shared/select'
import { DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { lineDeliveryApi, deliveryShare, orderFees, orderProfit, type ProfitOrder } from '@/lib/api/helpers/line-delivery'
import { useNarrowViewport } from '@/lib/use-narrow-viewport'
import { yen } from './prices'
import { formatOrderNumber } from '../format'
import styles from './line.module.css'

const sum = <T,>(rows: T[], pick: (row: T) => number) => rows.reduce((total, row) => total + pick(row), 0)
/** 直近12か月。日本の時刻で数える。 */
export function profitMonths(now: Date): Array<{ value: string; label: string }> {
  const [year, month] = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit' }).format(now).split('-').map(Number)
  return Array.from({ length: 12 }, (_, back) => { const at = new Date(Date.UTC(year!, month! - 1 - back, 1)); return { value: at.toISOString().slice(0, 7), label: `${at.getUTCFullYear()}年${at.getUTCMonth() + 1}月` } })
}
const day = (at: string) => new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(at))

/** デリバリー › 利益。総売上・手数料・純利益を、月ごとと注文ごとに見る。 */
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

  const sales = sum(orders, (row) => row.items)
  const fees = sum(orders, orderFees)
  const lines: Array<[string, number, string?]> = [
    ['総売上', sales],
    ['配達料（お店の負担分）', -sum(orders, deliveryShare), `Uber Direct ${yen(sum(orders, (row) => row.courierCost))} − お客さまの負担 ${yen(sum(orders, (row) => row.customerFee))}`],
    ['カード決済手数料', -sum(orders, (row) => row.cardFee)],
    ['musubo 利用料', -sum(orders, (row) => row.musuboFee)],
  ]
  return <>
    {picker}
    <KpiBand aria-label="利益のまとめ">
      <KpiCard title="総売上" icon={null} value={null} unit="" valueText={yen(sales)} detail="商品の代金の合計" />
      <KpiCard title="手数料" icon={null} value={null} unit="" valueText={yen(fees)} detail="配達料・カード決済・利用料" />
      <KpiCard title="純利益" icon={null} value={null} unit="" valueText={yen(sales - fees)} detail="総売上 − 手数料" />
      <KpiCard title="LINE の注文数" icon={null} value={orders.length} unit="件" detail="お届け済みの注文" />
    </KpiBand>
    <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
      <SectionHeader title="内訳" />
      <table className={styles.compare}>
        <thead className="sr-only"><tr><th scope="col">項目</th><th scope="col">金額</th></tr></thead>
        <tbody>{lines.map(([label, value, note]) => <tr key={label}><th scope="row">{label}{note ? <small>{note}</small> : null}</th><td>{yen(value)}</td></tr>)}</tbody>
        <tfoot><tr><th scope="row">純利益</th><td>{yen(sales - fees)}</td></tr></tfoot>
      </table>
      <p className={styles.text}>材料費と人件費は引いていません。</p>
    </Card>
    <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
      <SectionHeader title="注文別の明細" />
      {narrow ? <ul className={styles.rows}>{orders.map((order) => <li key={order.id} className={styles.row}><span className={styles.words}>{order.summary}<small>{day(order.at)}・{formatOrderNumber(order.orderNumber)}</small><small>総売上 {yen(order.items)}・手数料 {yen(orderFees(order))}</small></span><span className={styles.gain}><small>純利益</small><strong>{yen(orderProfit(order))}</strong></span></li>)}</ul>
        : <DataTable columnSizing="content" label="注文別の明細"><thead><TableHeadRow><Th>日時</Th><Th>注文番号</Th><Th grow>注文内容</Th><Th align="right">総売上</Th><Th align="right">手数料</Th><Th align="right">純利益</Th></TableHeadRow></thead>
          <tbody>{orders.map((order) => <Tr key={order.id}><Td>{day(order.at)}</Td><Td>{formatOrderNumber(order.orderNumber)}</Td><Td grow>{order.summary}</Td><Td align="right">{yen(order.items)}</Td><Td align="right">{yen(orderFees(order))}</Td><Td align="right"><strong>{yen(orderProfit(order))}</strong></Td></Tr>)}</tbody></DataTable>}
    </Card>
  </>
}
