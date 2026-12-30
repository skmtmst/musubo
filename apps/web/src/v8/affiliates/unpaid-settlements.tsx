'use client'

import { useStaffIdentity } from '@/lib/staff-role'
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
import { formatNumber } from '@/lib/format'
import { PayoutStepUpDialog } from './payment-dialogs'
import { payoutPreparationFailure, existingPayoutMessage, PAYOUT_UNSURE, downloadPayout } from './payout-preparation'
import { MANUAL_ONLY_PAYOUT_REASON } from './transfer'
import { formatYen } from './display'
import { releasePayoutExport, listHeldPayoutExports } from './payout-export-memory'
import { notifyToast } from '@/components/shared/toast'
import { TableSkeleton } from '@/components/shared/skeleton'

type Item = UnpaidSettlementPage['items'][number]
type Batch = AffiliateSettlementResume['batch']

function announceExported(item: Item) {
  notifyToast(`${new Date(item.periodFrom).toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', timeZone: 'Asia/Tokyo' })}・${formatYen(item.totalAmount)}の振込データは、すでに書き出し済みです。`, { tone: 'info' })
}

export function UnpaidSettlements({ accountId, currentSettlementId, currentReady = true, accountName = accountId }: {
  accountId: string; currentSettlementId?: string; currentReady?: boolean; accountName?: string
}) {
  const identity = useStaffIdentity()
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [page, setPage] = useState(1)
  const [data, setData] = useState<UnpaidSettlementPage | null>(null)
  const [confirmed, setConfirmed] = useState<string[]>([])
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
      const receipts = listHeldPayoutExports(accountId).filter(row => !response.data.items.some(item => item.settlementId === row.settlementId))
      const checked = await Promise.all(receipts.map(async receipt => {
        try {
          const result = await api.affiliates.settlementCurrent(accountId, receipt)
          if (!result.success) return null
          const batch = result.data?.batch
          if (!batch || batch.id !== receipt.batchId) { releasePayoutExport(receipt.batchId); return null }
          return batch.state !== 'created' ? receipt.batchId : null
        } catch { return null }
      }))
      if (seq !== generation.current) return
      setConfirmed(checked.filter((id): id is string => Boolean(id)))
      setData(response.data)
      if (!response.data.items.length && page > 1) setPage(value => value - 1)
    } catch (cause) {
      if (seq === generation.current) setLoadError(describeApiFailure(cause, '未払いの締めの読み込み'))
    } finally { if (seq === generation.current) setLoading(false) }
  }, [accountId, page, identity?.id])
  useEffect(() => { void load(); return () => { generation.current += 1 } }, [load])
  const refresh = () => { setError(''); setExisting(null); invalidateApiReads('/api/affiliate-settlements'); void load() }
  const remove = (item: Item) => setData(value => value ? { ...value, items: value.items.filter(row => row.settlementId !== item.settlementId) } : value)
  const prepare = async (item: Item) => {
    if (busy || loading) return
    const seq = generation.current
    setBusy(true)
    setError('')
    setExisting(null)
    try {
      const current = await api.affiliates.settlementCurrent(accountId, { periodFrom: item.periodFrom, periodTo: item.periodTo, settlementId: item.settlementId })
      if (!current.success) throw new Error('締めを読み直せませんでした')
      if (current.data?.settlementId !== item.settlementId) {
        const stale = listHeldPayoutExports(accountId).find(row => row.settlementId === item.settlementId)
        if (stale) releasePayoutExport(stale.batchId)
        throw new Error('締めが変わりました。読み直してください')
      }
      if (seq !== generation.current) return
      const receipt = listHeldPayoutExports(accountId).find(held => held.settlementId === item.settlementId)
      if (receipt && current.data.batch?.id !== receipt.batchId) {
        releasePayoutExport(receipt.batchId)
        setError('受け取り待ちの振込データを確認できません。読み直してください。')
        return
      }
      if (current.data.state === 'paid' || (current.data.batch && current.data.batch.state !== 'created')) {
        if (receipt && current.data.batch) {
          setTarget({ item, batch: current.data.batch }); return
        }
        announceExported(item)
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
  const held = listHeldPayoutExports(accountId)
  const recovered: Item[] = held.filter(row => confirmed.includes(row.batchId) && row.settlementId && !data?.items.some(item => item.settlementId === row.settlementId))
    .map(row => ({ ...row }))
  const items = currentReady ? [...(data?.items ?? []), ...recovered].filter(item => item.settlementId !== currentSettlementId).sort((a, b) => a.periodFrom.localeCompare(b.periodFrom)) : []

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
        {!data ? <TableSkeleton columns={['50%', '50%', '60%', '80%']} rows={2} rowHeight={52} /> : <tbody>{items.map(item => {
          const excludedCount = item.excludedDeletedCount ?? 0
          const excludedAmount = item.excludedDeletedAmount ?? 0
          const manualOnly = item.payeeCount === 0 && excludedCount > 0
          return <Tr key={item.settlementId}>
            <Td>{new Intl.DateTimeFormat('ja-JP', { year: 'numeric', month: 'long', timeZone: 'Asia/Tokyo' }).format(new Date(item.periodFrom))}</Td>
            <Td align="right">
              {manualOnly ? (
                <span className="whitespace-nowrap">{`手で精算 ${formatNumber(excludedCount)} 件`}</span>
              ) : excludedCount > 0 ? (
                <span className="inline-flex flex-col items-end leading-tight">
                  <span className="whitespace-nowrap">{`${item.payeeCount} 人`}</span>
                  <span className="whitespace-nowrap text-ink-faint">{`ほか手で精算 ${formatNumber(excludedCount)} 件`}</span>
                </span>
              ) : (
                `${item.payeeCount} 人`
              )}
            </Td>
            <Td align="right">
              {excludedCount > 0 && !manualOnly ? (
                <span className="inline-flex flex-col items-end leading-tight">
                  <span className="whitespace-nowrap">{formatYen(item.totalAmount)}</span>
                  <span className="whitespace-nowrap text-ink-faint">{`CSV ${formatYen(item.totalAmount - excludedAmount)}`}</span>
                </span>
              ) : (
                formatYen(item.totalAmount)
              )}
            </Td>
            <ActionCell><Button disabled={busy || loading || manualOnly} title={manualOnly ? MANUAL_ONLY_PAYOUT_REASON : undefined} onClick={() => { if (!manualOnly) void prepare(item) }}>{manualOnly ? '手で精算' : recovered.some(row => row.settlementId === item.settlementId) ? 'CSVを受け取る' : 'CSVを作る'}</Button></ActionCell>
          </Tr>
        })}</tbody>}
      </DataTable>}
    {data && (page > 1 || data.hasMore) ? <CursorPagination page={page} pageSize={50} shown={items.length} total={null} hasNext={data.hasMore}
      disabled={busy || loading} onPrevious={() => setPage(page - 1)} onNext={() => setPage(page + 1)} ariaLabel="未払いの締めのページ送り" /> : null}
    {target ? <PayoutStepUpDialog batch={target.batch} accountId={accountId} accountName={accountName} period={target.item}
      onClose={() => { setTarget(null); refresh() }}
      onFoundExported={() => { /* 窓の対象は本人確認が終わるまで固定する */ }}
      onAlreadyExported={() => { announceExported(target.item); remove(target.item); setTarget(null); refresh() }}
      onExported={url => { if (!mounted.current) return; remove(target.item); setTarget(null); downloadPayout(url); refresh() }} /> : null}
  </Card>
}
