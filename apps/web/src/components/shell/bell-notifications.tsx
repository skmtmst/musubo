'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import type { NotificationCenterItem } from '@line-crm/shared'
import { BellPanel, MARK_ALL_CHANGED_NOTICE, isSystemNotification, markAllRangeReason, notificationQueryForTab, sendMarkAllRead, type BellPanelItem, type BellPanelState, type MarkAllRangeState, type NotificationTab } from '@/v8/notifications/public/bell/index'
import type { TopBarNotificationsPopover } from '@/components/shared/top-bar'
import { notificationDestination, notificationLinkLabel } from '@/v8/notifications/public/destination/index'
import { loadFailureCopy, loadFailureNotice } from '@/components/shared/api-error-message'
import { formatDateTime, formatRelative, formatYmd } from '@/lib/format'
import { useStaffRole } from '@/lib/staff-role'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { notifyToast } from '@/components/shared/toast'
import Notice from '@/components/shared/notice'
import { loadNotificationCenter, type NotificationAccount, type NotificationScope, type ScopedCenterData, type ScopedNotification } from './notification-center-data'

/** 小窓に出す最大の件数（絵 mV28V）。 */
export const BELL_POPOVER_LIMIT = 5
/** 読む件数。通知の一覧と同じ 50 件から未読を先に並べ、先頭の5件を出す。 */
const FETCH_LIMIT = 50

/** 未読が先・それぞれの中は口の順（新しい順）。通知の一覧と同じ並び。 */
export function bellOrder<T extends NotificationCenterItem>(items: T[]): T[] {
  const newestFirst = (rows: T[]) => [...rows].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  return [...newestFirst(items.filter((item) => !item.isRead)), ...newestFirst(items.filter((item) => item.isRead))]
}

const NO_ACCOUNTS: NotificationAccount[] = []

/**
 * ★V8 ベルの小窓の中身（取得・既読・行き先）。見た目は `v8/notifications/bell-panel.tsx`。
 *
 * 通知の一覧（`v8/notifications/list.tsx`）と同じ口・同じ判定を使う：
 *   一覧 `api.notifications.center.list`・既読 `markRead`・まとめて既読 `markAllRead`
 *   タブ「すべて・未読・システム」（未読は口の unread=1、システムは category=error）
 *   行き先 `notificationDestination`（ダッシュボードの通知パネルと同じ判定＋EC連携）。
 * 既読は押した瞬間に反映し、失敗したら知らせて実際の既読状態を読み直す。
 * すべて既読は、一覧と一緒に読んだ店ごとの範囲をそのまま送る（開いた後に届いた知らせは未読のまま）。
 * 未読の数が変わったら onUnreadChange でベルの赤い札へ返す。
 */
export default function BellNotifications({
  popover,
  target,
  hqOrigin = false,
  accounts = NO_ACCOUNTS,
  onAccountChange,
  onUnreadChange,
}: {
  hqOrigin?: boolean
  popover: TopBarNotificationsPopover
  /** 統括全店・個別店・店未選択を区別し、未選択から全店へ広げない。 */
  target: NotificationScope
  /** 統括で使えるアカウント一覧。個別アカウント画面では選択中だけ読む。 */
  accounts?: NotificationAccount[]
  onAccountChange: (accountId: string, after?: () => void) => void
  onUnreadChange: (count: number | null) => void
}) {
  const router = useRouter()
  const accountId = target.kind === 'store' ? target.accountId : null
  const targetKind = target.kind
  const loadTarget = useMemo<NotificationScope>(() => targetKind === 'store' && accountId ? { kind: 'store', accountId } : { kind: targetKind === 'all' ? 'all' : 'none' }, [targetKind, accountId])
  const role = useStaffRole()
  const canMarkReadByRole = role === 'owner' || role === 'admin' || role === 'staff'
  const markAllReadLockedReason = usePermissionLockReason(canMarkReadByRole, 'manager')
  const canMarkRead = canMarkReadByRole && !markAllReadLockedReason
  const { open, onClose } = popover
  // 上の未読数の更新で親が描き直されても、同じ対象への読込は起こし直さない。
  const accountsKey = JSON.stringify(accounts.map(({ id, label }) => ({ id, label })))
  const notificationAccounts = useMemo(() => JSON.parse(accountsKey) as NotificationAccount[], [accountsKey])
  const scopeKey = JSON.stringify([loadTarget, accountsKey])
  const mutationScope = useRef({ key: scopeKey })
  if (mutationScope.current.key !== scopeKey) mutationScope.current = { key: scopeKey }
  const scope = mutationScope.current
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const [tab, setTab] = useState<NotificationTab>('all')
  const [data, setData] = useState<ScopedCenterData | null>(null)
  /* data を読んだ時の店の印。店を切り替えた直後は前の店の data が残るので、印が違う間は押させない。 */
  const [dataKey, setDataKey] = useState('')
  const [state, setState] = useState<BellPanelState>('loading')
  const [error, setError] = useState<{ message: string; retryable: boolean } | null>(null)
  /* すべて既読の範囲。1件の既読を送っている間と、その後に読み直している間は loading。 */
  const [rangeState, setRangeState] = useState<'idle' | 'loading' | 'error'>('idle')
  const rangeRequest = useRef(0)
  const pendingMarks = useRef(new Set<Promise<unknown>>())
  const markingAll = useRef(false)
  const [rangeChanged, setRangeChanged] = useState(false)
  const rangeStatus: MarkAllRangeState = rangeState === 'loading' || state !== 'ready' || dataKey !== scopeKey ? 'loading'
    : rangeState === 'error' || !data || !data.loadedAccountIds.every((id) => data.markAllScopes[id]) ? 'error'
    : 'ready'
  const markAllReadDisabledReason = role === null || markAllReadLockedReason || data?.unreadCount === 0
    ? undefined
    : data?.unreadCount === null || !data
      ? '未読件数を確認できないため、すべて既読にできません。'
      : markAllRangeReason(rangeStatus)
  const requestId = useRef(0)
  const dataRef = useRef(data)
  dataRef.current = data
  const unreadRef = useRef(onUnreadChange)
  unreadRef.current = onUnreadChange

  /* quiet は、まとめて既読の後の読み直し（中身を出したまま入れ替える）。 */
  const load = useCallback(async (quiet = false) => {
    const id = ++requestId.current
    const key = mutationScope.current.key
    /* 1件の既読を送っている間に読んだ範囲は使わず、送り終えてから読み直す。 */
    const rangeId = pendingMarks.current.size === 0 ? ++rangeRequest.current : null
    if (!quiet) setState('loading')
    setError(null)
    try {
      const result = await loadNotificationCenter(loadTarget, notificationAccounts, { ...notificationQueryForTab(tab), limit: FETCH_LIMIT })
      if (id !== requestId.current) return
      setData(result)
      setDataKey(key)
      if (rangeId !== null && rangeId === rangeRequest.current && pendingMarks.current.size === 0) setRangeState('idle')
      else void refreshRangesRef.current()
      setState(result ? 'ready' : 'no-account')
      unreadRef.current(result?.unreadCount ?? (loadTarget.kind === 'none' ? 0 : null))
    } catch (caught) {
      if (id !== requestId.current) return
      setData(null)
      unreadRef.current(null)
      setError({ message: loadFailureNotice(caught, '通知'), retryable: loadFailureCopy(caught, '通知').retryable })
      setState('error')
    }
  }, [loadTarget, notificationAccounts, tab])
  const loadRef = useRef(load)
  loadRef.current = load

  /*
   * 1件の既読がすべて終わってから、一覧・数・範囲を1回の読み取りで読み直す。
   * 範囲だけを読み直すと、その間に届いた通知が範囲には入るのに小窓の数と一覧には出ず、見えない通知まで既読にしてしまう。
   */
  const refreshRanges = async () => {
    const id = ++rangeRequest.current
    const at = scope
    const isCurrent = () => mounted.current && at === mutationScope.current && id === rangeRequest.current
    setRangeState('loading')
    while (pendingMarks.current.size > 0) await Promise.allSettled([...pendingMarks.current])
    if (isCurrent()) void loadRef.current(true)
  }
  const refreshRangesRef = useRef(refreshRanges)
  refreshRangesRef.current = refreshRanges

  // 店が変わったら範囲の状態と知らせを捨てる。小窓を閉じたら知らせを消す。
  useEffect(() => { setRangeState('idle'); setRangeChanged(false) }, [scope])
  useEffect(() => { if (!open) setRangeChanged(false) }, [open])

  // 開くたび・タブを変えるたびに読み直す（閉じている間は読まない）。
  useEffect(() => {
    if (open) void load()
    return () => { requestId.current += 1 }
  }, [open, load])

  const apply = useCallback((next: ScopedCenterData) => {
    setData(next)
    unreadRef.current(next.unreadCount)
  }, [])

  const markRead = useCallback((item: ScopedNotification) => {
    if (!canMarkRead || !data || item.isRead) return
    apply({
      ...data,
      items: data.items.map((row) => (row.id === item.id && row.sourceAccountId === item.sourceAccountId ? { ...row, isRead: true } : row)),
      counts: { ...data.counts, unread: Math.max(0, data.counts.unread - 1) },
      unreadCount: data.unreadCount === null ? null : Math.max(0, data.unreadCount - 1),
    })
    const sending = (async () => {
      try {
        const response = await (await import('@/lib/api')).api.notifications.center.markRead(item.id, item.sourceAccountId)
        if (!response.success) throw new Error(response.error)
      } catch {
        /* 実際の既読の状態は、送り終えた後の読み直し（refreshRanges）で一覧・数・範囲ごと入れ直す。 */
        if (!mounted.current || scope !== mutationScope.current) return
        notifyToast('通知を既読にできませんでした。', { tone: 'error' })
      }
    })()
    pendingMarks.current.add(sending)
    void sending.finally(() => { pendingMarks.current.delete(sending) })
    void refreshRangesRef.current()
  }, [apply, canMarkRead, data, scope])

  /*
   * すべて既読：読めた店ごとの範囲を送る。押した瞬間に反映し、送れた店はそのまま、送れなかった店の分だけ戻す。
   * 数が変わっていた店があれば、自動では押し直さず読み直して小窓に知らせる。
   */
  const markAllRead = useCallback(async () => {
    if (!canMarkRead || !data || data.unreadCount === null || data.unreadCount === 0 || data.loadedAccountIds.length === 0 || markingAll.current || rangeStatus !== 'ready') return
    const ranges = data.loadedAccountIds.map((accountId) => ({ accountId, scope: data.markAllScopes[accountId]! }))
    const expected = (rows: typeof ranges) => rows.reduce((sum, { scope: range }) => sum + range.expectedCount, 0)
    const before = data
    const request = requestId.current
    const at = scope
    markingAll.current = true
    setRangeChanged(false)
    apply({
      ...data,
      items: data.items.map((row) => ({ ...row, isRead: true })),
      counts: { ...data.counts, unread: Math.max(0, data.counts.unread - expected(ranges)) },
      unreadCount: Math.max(0, data.unreadCount - expected(ranges)),
    })
    try {
      const outcomes = await sendMarkAllRead(ranges, 'all')
      if (!mounted.current || at !== mutationScope.current) return
      const undone = ranges.filter(({ accountId }) => outcomes.get(accountId) !== 'done')
      const current = dataRef.current
      if (undone.length > 0 && current && requestId.current === request) {
        const back = new Set(undone.map(({ accountId }) => accountId))
        const wasRead = new Map(before.items.map((row) => [`${row.sourceAccountId}:${row.id}`, row.isRead]))
        apply({
          ...current,
          items: current.items.map((row) => back.has(row.sourceAccountId) ? { ...row, isRead: wasRead.get(`${row.sourceAccountId}:${row.id}`) ?? row.isRead } : row),
          counts: { ...current.counts, unread: current.counts.unread + expected(undone) },
          unreadCount: current.unreadCount === null ? null : current.unreadCount + expected(undone),
        })
      }
      const failed = undone.filter(({ accountId }) => outcomes.get(accountId) === 'failed')
      if (failed.length > 0) {
        const labels = new Map(notificationAccounts.map(({ id, label }) => [id, label.trim()]))
        const names = loadTarget.kind === 'all' ? [...new Set(failed.map(({ accountId }) => labels.get(accountId) || '一部の店舗'))].join('、') : ''
        notifyToast(names ? `${names} の通知を既読にできませんでした。` : '通知をまとめて既読にできませんでした。', { tone: 'error' })
      }
      if (undone.some(({ accountId }) => outcomes.get(accountId) === 'changed')) setRangeChanged(true)
      void loadRef.current(true)
    } finally {
      markingAll.current = false
    }
  }, [apply, canMarkRead, data, loadTarget.kind, notificationAccounts, rangeStatus, scope])

  const shown = useMemo(() => (data ? bellOrder(data.items).slice(0, BELL_POPOVER_LIMIT) : []), [data])
  const today = formatYmd(new Date())
  const items: BellPanelItem[] = shown.map((item) => {
    const day = formatYmd(item.createdAt)
    return {
      id: `${item.sourceAccountId}:${item.id}`,
      // 請求は会社で1つなので、店の名前を付けない。
      title: accountId || item.eventType === 'billing_payment_failed' ? item.title : `${item.sourceAccountName}：${item.title}`,
      body: item.body,
      kind: isSystemNotification(item) ? 'system' : 'other',
      unread: !item.isRead,
      time: formatRelative(item.createdAt, undefined, '日時不明'),
      timeTitle: formatDateTime(item.createdAt, '日時不明'),
      period: day === '' ? 'unknown' : day === today ? 'today' : 'earlier',
      linkLabel: notificationLinkLabel(item, { accountId: item.sourceAccountId }),
    }
  })
  const partialNotice = data && data.failedAccountLabels.length > 0 ? (
    <Notice tone="warn" compact role="status" message={`${data.failedAccountLabels.join('、')} の通知を読み込めませんでした。読めた店舗の通知を表示しています。${data.unreadCount === null ? '全店の未読件数を確認できないため、すべて既読にできません。' : '全店の未読件数は確認できません。'}`} />
  ) : undefined

  const select = (id: string) => {
    const item = shown.find((row) => `${row.sourceAccountId}:${row.id}` === id)
    if (!item) return
    markRead(item)
    onClose()
    const nextContext = { accountId: item.sourceAccountId, hqOrigin }
    const destination = notificationDestination(item, nextContext)
    if (item.sourceAccountId !== accountId) {
      onAccountChange(item.sourceAccountId, () => {
        notifyToast(`${item.sourceAccountName} に切り替えました`, { tone: 'info' })
        router.push(destination)
      })
    } else router.push(destination)
  }

  return (
    <BellPanel
      open={open}
      onClose={onClose}
      getAnchor={popover.getAnchor}
      id={popover.id}
      state={state}
      items={items}
      unreadCount={data?.unreadCount ?? null}
      partialNotice={partialNotice}
      tab={tab}
      onTabChange={setTab}
      errorMessage={error?.message}
      notice={rangeChanged ? <Notice tone="warn" compact role="status" message={MARK_ALL_CHANGED_NOTICE} /> : undefined}
      onRetry={error?.retryable ? () => { void load() } : undefined}
      onSelect={select}
      onMarkAllRead={loadTarget.kind === 'none' ? undefined : () => { void markAllRead() }}
      markAllReadDisabled={role === null || Boolean(markAllReadLockedReason) || !data || data.unreadCount === null || data.unreadCount === 0 || rangeStatus !== 'ready'}
      markAllReadDisabledReason={markAllReadDisabledReason}
      markAllReadLockedReason={markAllReadLockedReason}
      onViewAll={() => { onClose(); router.push(hqOrigin ? '/notifications?from=hq' : '/notifications') }}
    />
  )
}
