'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type AffiliateSettlementResume } from '@/lib/api'
import type { UnpaidSettlementPage } from '@/lib/api/types/affiliates'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import SectionHeader from '@/components/shared/section-header'
import Notice from '@/components/shared/notice'
import ListState from '@/components/shared/list-state'
import { CursorPagination } from '@/components/shared/pagination'
import { DataTable, TableHeadRow, Th, Tr, Td, ActionCell } from '@/components/shared/table'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { PayoutStepUpDialog } from './payment-dialogs'
import { payoutPreparationFailure, existingPayoutMessage, PAYOUT_UNSURE, downloadPayout } from './payout-preparation'
import { formatYen } from './display'
import { TableSkeleton } from '@/components/shared/skeleton'

type Item = UnpaidSettlementPage['items'][number]
type Batch = AffiliateSettlementResume['batch']

export function UnpaidSettlements({ accountId, period }: {
  accountId: string; period: { periodFrom: string; periodTo: string }
}) {
  const [page, setPage] = useState(1)
  const [data, setData] = useState<UnpaidSettlementPage | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [existing, setExisting] = useState<Batch>(null)
  const [target, setTarget] = useState<{ item: Item; batch: Batch } | null>(null)
  const [existingItem, setExistingItem] = useState<Item | null>(null)
  const keys = useRef(new Map<string, string>())
  const generation = useRef(0)
  const load = useCallback(async () => {
    const seq = ++generation.current
    setLoading(true)
    setLoadError('')
    try {
      const response = await api.affiliates.unpaidSettlements(accountId, (page - 1) * 50)
      if (seq !== generation.current) return
      if (!response.success || !Array.isArray(response.data?.items)) throw new Error('締めを読み込めませんでした')
      setData(response.data)
    } catch (cause) {
      if (seq === generation.current) setLoadError(describeApiFailure(cause, '未払いの締めの読み込み'))
    } finally { if (seq === generation.current) setLoading(false) }
  }, [accountId, page])
  useEffect(() => { void load(); return () => { generation.current += 1 } }, [load])
  const refresh = () => { invalidateApiReads('/api/affiliate-settlements'); void load() }
  const remove = (item: Item) => setData(value => value ? { ...value, items: value.items.filter(row => row.settlementId !== item.settlementId) } : value)
  const prepare = async (item: Item) => {
    if (busy || loading) return
    const seq = generation.current
    setBusy(true)
    setError('')
    setExisting(null)
    try {
      const current = await api.affiliates.settlementCurrent(accountId, { periodFrom: item.periodFrom, periodTo: item.periodTo, settlementId: item.settlementId })
      if (!current.success || current.data?.settlementId !== item.settlementId) throw new Error('締めが変わりました。読み直してください')
      if (seq !== generation.current) return
      if (current.data.state === 'paid' || (current.data.batch && current.data.batch.state !== 'created')) {
        remove(item)
        setBusy(false)
        refresh()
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
      const failure = await payoutPreparationFailure(cause, accountId, { periodFrom: item.periodFrom, periodTo: item.periodTo, settlementId: item.settlementId })
      if (seq !== generation.current) return
      if (failure.kind === 'recovered' && failure.batch.state === 'created') setTarget({ item, batch: failure.batch })
      else if (failure.kind === 'existing' || failure.kind === 'recovered') { setExisting(failure.batch); setExistingItem(item) }
      else setError(failure.kind === 'uncertain' ? PAYOUT_UNSURE : failure.message)
    } finally { if (seq === generation.current) setBusy(false) }
  }
  const items = data?.items.filter(item => Date.parse(item.periodFrom) !== Date.parse(period.periodFrom)
    || Date.parse(item.periodTo) !== Date.parse(period.periodTo)) ?? []
  if (!loading && !loadError && !items.length && !data?.hasMore && page === 1) return null
  return <Card padding="default" layout="vertical" gap="normal" aria-label="まだ振り込んでいない締め" aria-busy={loading}>
    <SectionHeader title="まだ振り込んでいない締め" description="前の月までの締めから、銀行用CSVを作れます。古い順に表示しています。" />
    {error ? <Notice tone="warn" message={error} action={<Button onClick={refresh} disabled={loading || busy}>読み直す</Button>} /> : null}
    {existing ? <Notice tone="warn" message={existingPayoutMessage(existing)} action={existing.state === 'created' && existingItem ?
      <Button onClick={() => { setTarget({ item: existingItem, batch: existing }); setExisting(null) }}>すでにある振込データを開く</Button> : undefined} /> : null}
    {loadError ? <ListState kind="error" title="未払いの締めを読み込めませんでした" description={loadError} action={<Button onClick={refresh}>読み直す</Button>} />
      : <DataTable grid={{
        columns: 'minmax(140px, 1fr) minmax(80px, .5fr) minmax(140px, .75fr) 150px',
        padding: '0', headPadding: '0', gap: 'var(--polish-space-row)',
        rowHeight: 'var(--tpl-list-row-h)', bodyTextSize: 'var(--text-caption)', headTextSize: 'var(--text-micro)',
      }} label="未払いの締め">
        <thead><TableHeadRow><Th>月</Th><Th align="right">人数</Th><Th align="right">合計額</Th><Th align="right">操作</Th></TableHeadRow></thead>
        {!data ? <TableSkeleton columns={['50%', '50%', '60%', '80%']} rows={2} rowHeight={52} /> : <tbody>{items.map(item => <Tr key={item.settlementId}>
          <Td>{new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: 'long', timeZone: 'Asia/Tokyo' }).format(new Date(item.periodFrom))}</Td>
          <Td align="right">{item.payeeCount} 人</Td><Td align="right">{formatYen(item.totalAmount)}</Td>
          <ActionCell><Button disabled={busy || loading} onClick={() => { void prepare(item) }}>CSVを作る</Button></ActionCell>
        </Tr>)}</tbody>}
      </DataTable>}
    {data && (page > 1 || data.hasMore) ? <CursorPagination page={page} pageSize={50} shown={items.length} total={null} hasNext={data.hasMore}
      disabled={busy || loading} onPrevious={() => setPage(page - 1)} onNext={() => setPage(page + 1)} ariaLabel="未払いの締めのページ送り" /> : null}
    {target ? <PayoutStepUpDialog batch={target.batch} accountId={accountId} period={target.item}
      onClose={() => { setTarget(null); refresh() }}
      onFoundExported={batch => { setTarget(value => value ? { ...value, batch } : null) }}
      onAlreadyExported={() => { remove(target.item); setTarget(null); refresh() }}
      onExported={url => { remove(target.item); setTarget(null); downloadPayout(url); refresh() }} /> : null}
  </Card>
}
