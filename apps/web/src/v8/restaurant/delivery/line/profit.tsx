import { useCallback, useEffect, useState } from 'react'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import KpiBand from '@/components/shared/kpi-band'
import KpiCard from '@/components/shared/kpi-card'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import SectionHeader from '@/components/shared/section-header'
import Select from '@/components/shared/select'
import { DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { lineDeliveryApi, lineKept, uberEatsEstimate, type ProfitOrder } from '@/lib/api/helpers/line-delivery'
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

/** デリバリー › 利益。LINE で受けた注文を、Uber Eats で受けていた時と比べる。 */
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

  const eats = orders.map(uberEatsEstimate)
  const kept = sum(orders, lineKept)
  const eatsKept = sum(eats, (row) => row.kept)
  const gain = kept - eatsKept
  const ads = sum(eats, (row) => row.ads)
  const lines: Array<[string, number | null, number | null]> = [
    ['商品の代金', sum(orders, (row) => row.items), sum(eats, (row) => row.sales)],
    ['お客さまの配達料', sum(orders, (row) => row.customerFee), null],
    ['Uber の配達料', -sum(orders, (row) => row.courierCost), null],
    ['カード決済の手数料', -sum(orders, (row) => row.cardFee), null],
    ['musubo の利用料', -sum(orders, (row) => row.musuboFee), null],
    ['Uber Eats の手数料', null, -sum(eats, (row) => row.fee)],
    ...(ads > 0 ? [['Uber Eats の広告と割引', null, -ads] as [string, null, number]] : []),
  ]
  return <>
    {picker}
    <KpiBand aria-label="利益のまとめ">
      <KpiCard title="増えた利益（概算）" icon={null} value={null} unit="" valueText={signed(gain)} detail={`1件あたり ${signed(Math.round(gain / orders.length))}`} />
      <KpiCard title="手元に残った額" icon={null} value={null} unit="" valueText={yen(kept)} detail="実際の額" />
      <KpiCard title="Uber Eats なら（概算）" icon={null} value={null} unit="" valueText={yen(eatsKept)} detail="同じ注文で計算した概算" />
      <KpiCard title="LINE の注文" icon={null} value={orders.length} unit="件" detail="届け終えた注文" />
    </KpiBand>
    <Notice tone="info">LINE の額は、注文ごとの実際の数字です。Uber Eats の額は、同じ料理を売ったとして計算した概算です。材料費はどちらも同じなので入れていません。</Notice>
    <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
      <SectionHeader title="内わけ" actions={<Button size="compact" href="/restaurant-test/delivery?view=settings">比べる条件を直す</Button>} />
      <table className={styles.compare}>
        <thead><tr><th scope="col"><span className="sr-only">項目</span></th><th scope="col">LINE<small>実際の額</small></th><th scope="col">Uber Eats<small>概算</small></th></tr></thead>
        <tbody>{lines.map(([label, line, other]) => <tr key={label}><th scope="row">{label}</th><td>{line === null ? '—' : yen(line)}</td><td>{other === null ? '—' : yen(other)}</td></tr>)}</tbody>
        <tfoot><tr><th scope="row">手元に残る額</th><td>{yen(kept)}</td><td>{yen(eatsKept)}</td></tr></tfoot>
      </table>
    </Card>
    <Card appearance="outlined" layout="vertical" padding="default" gap="normal">
      <SectionHeader title="1件ごとの差" />
      {narrow ? <ul className={styles.rows}>{orders.map((order, index) => <li key={order.id} className={styles.row}><span className={styles.words}>{order.summary}<small>{day(order.at)}・{order.orderNumber}</small><small>手元に {yen(lineKept(order))}・Uber Eats なら {yen(eats[index]!.kept)}</small></span><strong className={styles.gain}>{signed(lineKept(order) - eats[index]!.kept)}</strong></li>)}</ul>
        : <DataTable columnSizing="content" label="1件ごとの差"><thead><TableHeadRow><Th>日時</Th><Th>注文番号</Th><Th grow>注文内容</Th><Th align="right">商品の代金</Th><Th align="right">手元に残った額</Th><Th align="right">Uber Eats なら（概算）</Th><Th align="right">差</Th></TableHeadRow></thead>
          <tbody>{orders.map((order, index) => <Tr key={order.id}><Td>{day(order.at)}</Td><Td>{order.orderNumber}</Td><Td grow>{order.summary}</Td><Td align="right">{yen(order.items)}</Td><Td align="right">{yen(lineKept(order))}</Td><Td align="right">{yen(eats[index]!.kept)}</Td><Td align="right"><strong>{signed(lineKept(order) - eats[index]!.kept)}</strong></Td></Tr>)}</tbody></DataTable>}
    </Card>
  </>
}
