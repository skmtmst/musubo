'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import AssetTemplatesList, { type AssetTableProps } from '@/v8/templates/public/asset-list'
import Dialog from '@/components/shared/dialog'
import ListState from '@/components/shared/list-state'
import Notice from '@/components/shared/notice'
import { RowMenu } from '@/components/shared/row-actions'
import StatusBadge from '@/components/shared/status-badge'
import { DataTable, TableHeadRow, Td, Th, Tr } from '@/components/shared/table'
import { ListLeadCell, ListLeadCol, ListLeadTh } from '@/components/shared/list-lead'
import { useListBulk } from '@/components/shared/use-list-bulk'
import { bulkFailureReason } from '@/components/shared/bulk-run-dialog'
import TruncatedText from '@/components/shared/truncated-text'
import { japaneseDetailOf } from '@/components/shared/api-error-message'
import { useListUrlState } from '@/components/shared/list-url-state'
import { notifyToast } from '@/components/shared/toast'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import { useAccount } from '@/contexts/account-context'
import { api, type BroadcastMessageAsset, type CouponStats } from '@/lib/api'
import { useFeatureAccess } from '@/lib/use-feature-access'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import CouponHistoryDrawer from './history-drawer'
import { COUPON_STATUS_WORDS, couponCount, couponPeriod, couponStatus, couponTypeLabel } from './words'
import styles from './coupons.module.css'
import { useIsStoreDevice } from '@/lib/store-device-identity'
import StoreDeviceCoupons from './store-device-coupons'

/**
 * クーポンの一覧（Pen クーポン独立_v01 1A-1・1A-2）。テンプレートのタブから独立させた画面。
 * 読み込み・フォルダ・検索・削除は、今までのクーポンのタブと同じ部品（AssetTemplatesList）をそのまま使う。
 * 足したもの：タイプ・使える期間・配った数・使われた数・停止中の状態、使用の履歴、公開を止める／再開する。
 */
export default function CouponsListV8() {
  const isStoreDevice = useIsStoreDevice()
  if (isStoreDevice) return <StoreDeviceCoupons />
  return <PcCouponsListV8 />
}

function PcCouponsListV8() {
  usePageTitle('クーポン')
  usePageCrumbs([{ label: 'ホーム', href: '/' }])
  const { selectedAccountId, loading } = useAccount()
  const canMutate = useFeatureAccess('templates')
  const lockedReason = usePermissionLockReason(canMutate)
  const [urlView, setUrlView] = useListUrlState({ q: '' })
  const setQuery = useCallback((q: string) => setUrlView({ q }), [setUrlView])
  const page = useMemo(() => ({
    title: 'クーポン',
    help: 'クーポンを作って配り、使われた数を確かめます。',
    emptyDescription: 'クーポンを作ると、配信・友だちQRコード・リッチメニューからお客さまに渡せます。',
    renderTable: (props: AssetTableProps) => <CouponTable {...props} />,
  }), [])
  if (!selectedAccountId) return <ListState kind={loading ? 'loading' : 'empty'} title={loading ? undefined : 'LINEアカウントを選んでください'} />
  return <AssetTemplatesList key={selectedAccountId} kind="coupon" accountId={selectedAccountId} page={page}
    canMutate={canMutate} lockedReason={lockedReason} onChanged={() => undefined} query={urlView.q} setQuery={setQuery} />
}

function CouponTable({ items, canMutate, lockedReason, onEdit, onDelete, reload, scopeKey }: AssetTableProps) {
  const ids = items.map(item => item.id).join(',')
  const [stats, setStats] = useState<Record<string, CouponStats>>({})
  const [statsVersion, setStatsVersion] = useState(0)
  const [history, setHistory] = useState<{ id: string; name: string } | null>(null)
  const [stopTarget, setStopTarget] = useState<BroadcastMessageAsset | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    let current = true
    if (!ids) { setStats({}); return }
    // 数が取れなくても一覧は出す（数の列は「—」）。
    api.coupons.stats(ids.split(',')).then(result => { if (current && result.success) setStats(result.data) }).catch(() => undefined)
    return () => { current = false }
  }, [ids, statsVersion])
  const refresh = () => setStatsVersion(value => value + 1)
  const stop = async () => {
    if (!stopTarget || busy) return
    setBusy(true); setError('')
    try {
      const result = await api.coupons.stop(stopTarget.id)
      if (!result.success) throw new Error(result.error)
      if (!alive.current) return
      notifyToast('公開を止めました')
      setStopTarget(null); refresh()
    } catch (reason) { if (alive.current) setError(japaneseDetailOf(reason) || '公開を止められませんでした。もう一度お試しください。') }
    finally { if (alive.current) setBusy(false) }
  }
  const resume = async (item: BroadcastMessageAsset) => {
    try {
      const result = await api.coupons.resume(item.id)
      if (!result.success) throw new Error(result.error)
      notifyToast('公開を再開しました')
      refresh()
    } catch (reason) { notifyToast(japaneseDetailOf(reason) || '公開を再開できませんでした。もう一度お試しください。', { tone: 'error' }) }
  }
  const stopStats = stopTarget ? stats[stopTarget.id] : undefined
  /* 一覧の左はしの四角と、まとめて操作。「…」のうち、まとめてやって安全なのは「公開を止める」だけ（削除は1件ずつ確かめる）。 */
  const { selectedAccountId } = useAccount()
  /* 公開を止める・再開するは、サーバと同じくオーナーか管理者だけ。 */
  const staffRole = useStaffRole()
  const canStop = canMutate && canManageRole(staffRole)
  const stopLockedReason = canStop || staffRole === null ? undefined : canMutate ? PERMISSION_LOCK_REASON.manager : lockedReason
  const bulk = useListBulk<BroadcastMessageAsset>({
    items,
    getId: (item) => item.id,
    getName: (item) => item.name,
    noun: 'クーポン',
    accountId: selectedAccountId,
    resetKey: scopeKey,
    canEdit: canMutate,
    pending: staffRole === null,
    onChanged: () => { refresh(); void reload() },
    actions: [{
      key: 'stop', button: '公開を止める', label: '公開を止める', lockedReason: canStop ? null : PERMISSION_LOCK_REASON.manager,
      applies: (item) => { const status = couponStatus(item, stats[item.id]); return status === 'published' || status === 'unpublished_changes' },
      skipReason: '公開中ではないクーポン',
      note: '止めたあとは新しく配れません。受け取り済みの人は、期限まで今までどおり使えます。あとから公開を再開できます。',
      run: async (item) => {
        try {
          const result = await api.coupons.stop(item.id)
          if (!result.success) throw new Error('公開を止められませんでした')
        } catch (cause) { throw new Error(bulkFailureReason(cause, '公開を止められませんでした')) }
      },
    }],
  })
  return <>
    <DataTable aria-label="クーポン一覧">
      {/* 左はしは共通の幅。ほかの列は前の重み（全体に対する割合）のまま、名前が残りを取る。操作は「…」が枠に収まる固定の幅。 */}
      <colgroup>
        <ListLeadCol />
        <col />
        <col style={{ width: '18.52%' }} />
        <col style={{ width: '14.81%' }} />
        <col style={{ width: '11.11%' }} />
        <col style={{ width: '11.11%' }} />
        <col style={{ width: '14.81%' }} />
        <col style={{ width: '56px' }} />
      </colgroup>
      <thead><TableHeadRow><ListLeadTh selection={bulk.pageSelection} /><Th>クーポン名</Th><Th>タイプ</Th><Th>使える期間</Th><Th>配った数</Th><Th>使われた数</Th><Th>状態</Th>
        <Th columnKind="menu" aria-label="操作" /></TableHeadRow></thead>
      <tbody>{items.map(item => {
        const stat = stats[item.id], status = couponStatus(item, stat), words = COUPON_STATUS_WORDS[status], type = couponTypeLabel(item)
        const published = status === 'published' || status === 'unpublished_changes' || status === 'stopped'
        return <Tr key={item.id} selected={bulk.isSelected(item.id) || undefined}>
          <ListLeadCell selection={bulk.rowSelection(item)} />
          <Td>{canMutate ? <Link className={styles.nameLink} href={`/coupons/edit?id=${encodeURIComponent(item.id)}`}><TruncatedText value={item.name} /></Link> : <TruncatedText value={item.name} />}</Td>
          <Td>{type ? <StatusBadge tone="info">{type}</StatusBadge> : '—'}</Td>
          <Td><TruncatedText value={couponPeriod(item) || '—'} /></Td>
          <Td>{couponCount(item, stat?.receivedCount, '人')}</Td>
          <Td>{couponCount(item, stat?.usedCount, '回')}</Td>
          <Td><StatusBadge tone={words.tone}>{words.label}</StatusBadge></Td>
          <Td columnKind="menu"><RowMenu label={`${item.name}の操作`} items={[
            { id: 'edit', label: '編集する', disabled: !canMutate, lockedReason, onSelect: () => { if (canMutate) onEdit(item) } },
            { id: 'use', label: '一斉配信で使う', href: `/broadcasts/new?contentTemplateId=${encodeURIComponent(item.id)}`,
              disabled: !canMutate || status === 'stopped' || status === 'draft', lockedReason: lockedReason ?? (status === 'stopped' ? '公開を止めているクーポンは配れません' : status === 'draft' ? '公開してから配れます' : undefined) },
            { id: 'history', label: '使用の履歴', onSelect: () => setHistory({ id: item.id, name: item.name }) },
            ...(published ? [status === 'stopped'
              ? { id: 'resume', label: '公開を再開する', disabled: !canStop, lockedReason: stopLockedReason, onSelect: () => { if (canStop) void resume(item) } }
              : { id: 'stop', label: '公開を止める', disabled: !canStop, lockedReason: stopLockedReason, onSelect: () => { if (canStop) { setError(''); setStopTarget(item) } } }] : []),
            { id: 'delete', label: '削除する', tone: 'danger' as const, disabled: !canMutate, lockedReason, onSelect: () => { if (canMutate) onDelete(item) } },
          ]} /></Td>
        </Tr>
      })}</tbody>
    </DataTable>
    {bulk.bar}
    {bulk.dialog}
    <CouponHistoryDrawer coupon={history} canMutate={canMutate} lockedReason={lockedReason} onClose={() => setHistory(null)} onChanged={refresh} />
    <Dialog open={stopTarget !== null} title="このクーポンの公開を止めますか？" confirmLabel="公開を止める" cancelLabel="キャンセル"
      busy={busy} error={error} onCancel={() => { if (!busy) { setStopTarget(null); setError('') } }} onConfirm={() => void stop()}>
      <p className={styles.dialogText}>{stopTarget?.name}</p>
      <ul className={styles.dialogFacts}>
        <li>受け取り済み：{stopTarget ? couponCount(stopTarget, stopStats?.receivedCount, '人') : '—'}</li>
        <li>使える期間：{stopTarget ? couponPeriod(stopTarget) || '—' : '—'}</li>
      </ul>
      <Notice tone="info">止めたあとは新しく配れません。受け取り済みの人は、期限まで今までどおり使えます。あとから公開を再開できます。</Notice>
    </Dialog>
  </>
}
