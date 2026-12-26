'use client'
import { useEffect, useMemo, useState } from 'react'
import type { VisitStampGroupCard, VisitStampGroupStat } from '@line-crm/shared'
import Card from '@/components/shared/card'
import HelpTip from '@/components/shared/help-tip'
import ListState from '@/components/shared/list-state'
import Select from '@/components/shared/select'
import { DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { formatNumber } from '@/lib/format'
import { hqVisitStampsApi } from '@/lib/hq-visit-stamps-api'
import { jstDate } from '@/lib/jst-datetime'
import styles from './visit-stamps.module.css'
import group from './group.module.css'

/** 今月から12か月前まで。 */
function recentMonths(today: string): Array<{ value: string; label: string }> {
  const [year, month] = today.split('-').map(Number)
  return Array.from({ length: 13 }, (_, back) => {
    const at = year * 12 + month - 1 - back, y = Math.floor(at / 12), m = at % 12 + 1
    return { value: `${y}-${String(m).padStart(2, '0')}`, label: `${y}年${m}月` }
  })
}

/** 店ごとの数。店の間の持ち出しを見るための表。 */
export function StoreStats({ card, storeName }: { card: VisitStampGroupCard; storeName: (id: string) => string }) {
  const months = useMemo(() => recentMonths(jstDate()), []), [month, setMonth] = useState(months[0].value)
  const [rows, setRows] = useState<VisitStampGroupStat[] | null>(null), [error, setError] = useState<unknown>(null), [turn, setTurn] = useState(0)
  useEffect(() => {
    let current = true
    setRows(null); setError(null)
    hqVisitStampsApi.stats(card.id, month).then(({ data }) => { if (current) setRows(data) }).catch((reason: unknown) => { if (current) setError(reason) })
    return () => { current = false }
  }, [card.id, month, turn])
  const earn = (id: string) => {
    const rules = card.stores.find(store => store.accountId === id)?.rules
    return !rules ? '今は使っていません' : rules.mode === 'visit' ? '来店1回で1個' : `${formatNumber(rules.amountUnit)}円で1個`
  }
  const total = (key: 'given' | 'used') => (rows ?? []).reduce((sum, row) => sum + row[key], 0)
  return (
    <Card as="section" variant="form" className={styles.section} aria-label="店ごとの数">
      <div className={styles.sectionHead}><h2 className={styles.sectionTitle}>店ごとの数</h2><HelpTip label="店ごとの数の説明">その月にたまった数と、使われた特典の件数です。店から移した数・紙から移した数・取り消した分は入りません。店の間の精算が必要な時の目安になります。musubo がお金を動かすことはありません。</HelpTip></div>
      <div className={group.month}><Select aria-label="月" value={month} onChange={setMonth} options={months} /></div>
      {error ? <ListState kind="error" error={error} onRetry={() => setTurn(n => n + 1)} /> : rows === null ? <ListState kind="loading" /> : (
        <DataTable columnWeights={[2.6, 3.4, 3]}>
          <thead><TableHeadRow><Th>店</Th><Th>たまった</Th><Th>使った特典</Th></TableHeadRow></thead>
          <tbody>
            {rows.map(row => <Tr key={row.accountId}><Td>{storeName(row.accountId)}<span className={group.stores}>{earn(row.accountId)}</span></Td><Td>{formatNumber(row.given)}個</Td><Td>{formatNumber(row.used)}件</Td></Tr>)}
            <Tr><Td>合計</Td><Td>{formatNumber(total('given'))}個</Td><Td>{formatNumber(total('used'))}件</Td></Tr>
          </tbody>
        </DataTable>
      )}
    </Card>
  )
}
