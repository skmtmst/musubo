'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type AffiliateSettlementResume } from '@/lib/api'
import type { UnpaidSettlementPage } from '@/lib/api/types/affiliates'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import { DataTable, TableHeadRow, Th, Tr, Td } from '@/components/shared/table'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { PayoutStepUpDialog } from './payment-dialogs'
import { formatYen } from './display'

type Item = UnpaidSettlementPage['items'][number]
type Batch = AffiliateSettlementResume['batch']

export function UnpaidSettlements({ accountId, period }: {
  accountId: string; period: { periodFrom: string; periodTo: string }
}) {
  const [page, setPage] = useState(0)
  const [data, setData] = useState<UnpaidSettlementPage | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [target, setTarget] = useState<{ item: Item; batch: Batch } | null>(null)
  const keys = useRef(new Map<string, string>())
  const generation = useRef(0)
  const load = useCallback(async () => {
    const seq = ++generation.current
    setData(null)
    setError('')
    try {
      const response = await api.affiliates.unpaidSettlements(accountId, page * 50)
      if (seq !== generation.current) return
      if (!response.success || !Array.isArray(response.data?.items)) throw new Error('締めを読み込めませんでした')
      setData(response.data)
    } catch (cause) {
      if (seq === generation.current) setError(describeApiFailure(cause, '未払いの締めの読み込み'))
    }
  }, [accountId, page])
  useEffect(() => { void load(); return () => { generation.current += 1 } }, [load])
  const prepare = async (item: Item) => {
    if (busy) return
    const seq = generation.current
    setBusy(true)
    setError('')
    try {
      const current = await api.affiliates.settlementCurrent(accountId, { periodFrom: item.periodFrom, periodTo: item.periodTo, settlementId: item.settlementId })
      if (!current.success || current.data?.settlementId !== item.settlementId) throw new Error('締めが変わりました。読み直してください')
      if (seq !== generation.current) return
      if (current.data.state === 'paid' || (current.data.batch && current.data.batch.state !== 'created')) {
        setBusy(false)
        await load()
        return
      }
      let batch = current.data.batch
      if (!batch) {
        const key = keys.current.get(item.settlementId) ?? crypto.randomUUID()
        keys.current.set(item.settlementId, key)
        const response = await api.affiliates.createPayoutBatch({ lineAccountId: accountId,
          settlementId: item.settlementId, expectedVersion: current.data.version, bankFormat: 'zengin_csv' }, key)
        if (!response.success) throw new Error(response.error)
        batch = response.data
      }
      if (seq === generation.current) setTarget({ item, batch })
    } catch (cause) {
      if (seq === generation.current) setError(describeApiFailure(cause, '振込CSVの準備'))
    } finally { if (seq === generation.current) setBusy(false) }
  }
  const refresh = () => { invalidateApiReads('/api/affiliate-settlements'); void load() }
  const items = data?.items.filter(item => Date.parse(item.periodFrom) !== Date.parse(period.periodFrom)
    || Date.parse(item.periodTo) !== Date.parse(period.periodTo)) ?? []
  return <>
    {error ? <Notice tone="warn">{error}<Button onClick={refresh}>読み直す</Button></Notice> : null}
    {items.length ? <>
      <h3>まだ振り込んでいない締め</h3>
      <DataTable><thead><TableHeadRow><Th>月</Th><Th>人数</Th><Th>合計額</Th><Th>状態・操作</Th></TableHeadRow></thead>
        <tbody>{items.map(item => <Tr key={item.settlementId}>
          <Td>{new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: 'long', timeZone: 'Asia/Tokyo' }).format(new Date(item.periodTo))}</Td>
          <Td>{item.payeeCount} 人</Td><Td>{formatYen(item.totalAmount)}</Td>
          <Td>{item.csvExported ? 'CSV出力済み・支払い確認待ち' : <Button disabled={busy} onClick={() => { void prepare(item) }}>CSVを作る</Button>}</Td>
        </Tr>)}</tbody></DataTable>
    </> : null}
    {data && (page > 0 || data.hasMore) ? <>
      <Button disabled={page === 0 || busy} onClick={() => setPage(page - 1)}>前の50件</Button>
      <Button disabled={!data.hasMore || busy} onClick={() => setPage(page + 1)}>次の50件</Button>
    </> : null}
    {target ? <PayoutStepUpDialog batch={target.batch} accountId={accountId} period={target.item}
      onClose={() => { setTarget(null); refresh() }}
      onFoundExported={batch => { setTarget(value => value ? { ...value, batch } : null); refresh() }}
      onAlreadyExported={() => { setTarget(null); refresh() }}
      onExported={url => {
        if (url) { const anchor = document.createElement('a'); anchor.href = `${process.env.NEXT_PUBLIC_API_URL ?? ''}${url}`; anchor.download = ''; anchor.click() }
        setTarget(null); refresh()
      }} /> : null}
  </>
}
