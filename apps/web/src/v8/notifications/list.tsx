'use client'

/*
 * ★V8 通知（Pencil ）。ダッシュボードの通知パネルからの全件の行き先。
 *
 * 動き（呼ぶ API・既読・まとめて既読・さらに読み込む・失敗の扱い・URL の指定）は
 * 既存画面（app/notifications/page.tsx）と同じ。一覧の型（ListPage）と共通部品で構成している。
 * 動きの一覧は同じ場所の BEHAVIOR.md。
 */
import Link from '@/components/shared/list-navigation'
import Card from '@/components/shared/card'
import TextLink, { TextLinkLabel } from '@/components/shared/text-link'
import { useSamePageUrl } from '@/lib/use-same-page-url'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation'
import { CheckCheck, Sparkles, TriangleAlert } from 'lucide-react'
import type { BulkSnapshotScope, NotificationCenterData, NotificationCenterItem } from '@line-crm/shared'
import { api } from '@/lib/api'
import { useAccount } from '@/contexts/account-context'
import { usePageTitle } from '@/components/shell/page-chrome'
import { ListPage } from '@/components/templates'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import ListState from '@/components/shared/list-state'
import { Tabs } from '@/components/shared/tabs'
import { STATE_TEXT } from '@/components/shared/not-connected'
import { forbiddenMessageForRole, loadFailureCopyForRole, loadFailureNoticeForRole } from '@/components/shared/role-forbidden-message'
import { runOptimistic } from '@/lib/undoable'
import { notifyToast } from '@/components/shared/toast'
import { isDashboardNotificationData } from '@/components/dashboard/notification-summary'
import { formatDateTime, formatRelative } from '@/lib/format'
import { useStaffRole } from '@/lib/staff-role'
import { notificationDestination, notificationLinkLabel } from './destination'
import { MARK_ALL_CHANGED_NOTICE, markAllRangeReason, sendMarkAllRead, type MarkAllRangeState } from './mark-all-read'
import {
  NOTIFICATION_TABS,
  isLineTokenNotification,
  isSystemNotification,
  markAllCategoryForTab,
  notificationQueryForTab,
  notificationTabCount,
  notificationTabFromParam,
  type NotificationTab,
} from './tabs'
import styles from './list.module.css'

const PAGE_SIZE = 50

export default function NotificationsV8() {
  usePageTitle('通知')
  const router = useRouter()
  const samePageUrl = useSamePageUrl()
  const params = useSearchParams()
  const { selectedAccountId, loading: accountLoading } = useAccount()
  const role = useStaffRole()
  const roleRef = useRef(role); roleRef.current = role
  // 既読は自分の印なので担当者まで付けられる。閲覧のみ・権限が分からない間は操作を出さない。
  const canMarkRead = role === 'owner' || role === 'admin' || role === 'staff'
  const destinationContext = { accountId: selectedAccountId, hqOrigin: params.get('from') === 'hq' }
  // タブ「すべて・未読・システム」。前の ?category=error はシステム、update はすべてとして読む。
  const filter: NotificationTab = notificationTabFromParam(params.get('category'))
  const [items, setItems] = useState<NotificationCenterItem[]>([])
  // 読み込んだ範囲を未読が先・新しい順にする。追加取得後も同じ順を保つ。
  const orderedItems = useMemo(
    () => [...items].sort((a, b) => a.isRead !== b.isRead ? (a.isRead ? 1 : -1) : (b.createdAt ?? '').localeCompare(a.createdAt ?? '')),
    [items],
  )
  const [counts, setCounts] = useState<NotificationCenterData['counts'] | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState<unknown>(null)
  const lastListFailure = useRef<string | null>(null)
  const requestId = useRef(0)
  const markingIdsRef = useRef(new Set<string>())
  const markingAllRef = useRef(false)
  const [markingAll, setMarkingAll] = useState(false)
  /*
   * まとめて既読で送る範囲。一覧の1ページ目・数と同じ読み取りで受け取り、読んだ店・タブの印を付ける。
   * 印が今の店・タブと違う間（切り替えた直後）は読み中として扱い、前の店の範囲を送らない。
   */
  const [rangeEntry, setMarkAllRange] = useState<{ state: MarkAllRangeState; scope?: BulkSnapshotScope; viewKey?: string }>({ state: 'loading' })
  const rangeRequest = useRef(0)
  /* 1件ずつの既読の送信。範囲は、これが終わってから読む（送信の途中で数がずれないように）。 */
  const pendingMarksRef = useRef(new Set<Promise<unknown>>())
  /* 範囲を読んだ後に通った1件の既読があるか。1件も通らなければサーバーは変わっていないので、前の範囲のままでよい。 */
  const markSucceededRef = useRef(false)
  const [rangeChanged, setRangeChanged] = useState(false)
  const viewKeyRef = useRef('')
  const viewGeneration = useRef(0)
  const renderViewKey = `${selectedAccountId ?? ''}|${filter}`
  if (viewKeyRef.current !== renderViewKey) {
    viewKeyRef.current = renderViewKey
    viewGeneration.current += 1
    markingIdsRef.current.clear()
    markingAllRef.current = false
  }
  useEffect(() => { setMarkingAll(false); setRangeChanged(false) }, [renderViewKey])
  /*
   * 範囲の印は店・タブに切り替えの番号を足したもの。店の ID だけだと、店の情報を読み込み中に A→B→A と戻った時、
   * 前の A の範囲を今の A のものと取り違える。
   */
  const rangeKeyNow = () => `${viewKeyRef.current}#${viewGeneration.current}`
  const markAllRange: { state: MarkAllRangeState; scope?: BulkSnapshotScope } = rangeEntry.viewKey === rangeKeyNow() ? rangeEntry : { state: 'loading' }
  /* 読み直しを始める前の、読めていた範囲（1件の既読が全部失敗した時に戻す）。 */
  const rangeEntryRef = useRef(rangeEntry)
  if (rangeEntry.state === 'ready') rangeEntryRef.current = rangeEntry

  const selectFilter = (next: NotificationTab) => {
    const query = new URLSearchParams(params.toString())
    if (next === 'all') query.delete('category')
    else query.set('category', next)
    const text = query.toString()
    samePageUrl.replace(text ? `/notifications?${text}` : '/notifications')
  }

  const load = useCallback(async (offset: number, append: boolean) => {
    const id = ++requestId.current
    if (accountLoading) return
    if (!selectedAccountId) {
      setItems([])
      setCounts(null)
      setError('LINEアカウントを選択してください')
      setLoadError(null)
      setLoading(false)
      return
    }
    setLoading(true)
    if (!append) {
      setError('')
      setLoadError(null)
    }
    /* 1件の既読を送っている間に読んだ範囲は使わず、送り終えてから読み直す。 */
    const rangeId = !append && pendingMarksRef.current.size === 0 ? ++rangeRequest.current : null
    const viewKey = `${viewKeyRef.current}#${viewGeneration.current}`
    if (rangeId !== null) markSucceededRef.current = false
    if (!append) setMarkAllRange({ state: 'loading' })
    try {
      const response = await api.notifications.center.list(selectedAccountId, {
        ...notificationQueryForTab(filter),
        limit: PAGE_SIZE,
        offset,
      })
      if (id !== requestId.current) return
      if (!response.success) throw new Error(response.error)
      if (!isDashboardNotificationData(response.data)) throw new Error('invalid notification center response')
      /*
       * 続きが空なら、別の端末で既読などが進んで手元の数が古い。1ページ目から読み直し、数と範囲を同じ読み取りで新しくする
       * （空のまま止めないと、同じ空のページを何度も読みに行く）。
       */
      if (append && response.data.items.length === 0) { void loadRef.current(0, false); return }
      setItems((current) => {
        if (!append) return response.data.items
        const seen = new Set(current.map((row) => row.id))
        return [...current, ...response.data.items.filter((row) => !seen.has(row.id))]
      })
      /*
       * 数は範囲と同じ1ページ目の読み取りでだけ入れる。追加の読み込みで数だけ変えると、画面の数と押した時に送る範囲がずれる。
       */
      if (!append) setCounts(response.data.counts)
      if (rangeId !== null && rangeRequest.current === rangeId && pendingMarksRef.current.size === 0) {
        const scope = response.data.readScopes?.[markAllCategoryForTab(filter)]
        setMarkAllRange(scope ? { state: 'ready', scope, viewKey } : { state: 'error', viewKey })
      } else if (!append) {
        /* 数だけ新しくなり範囲は読めていないので、前に読めた範囲はもう戻さない（戻すと新しい数と古い範囲が混ざる）。 */
        rangeEntryRef.current = { state: 'loading' }
        void refreshRangeRef.current()
      }
      setLoadError(null)
      if (!append) setError('')
      else setError((current) => current === lastListFailure.current ? '' : current)
    } catch (caught) {
      if (id !== requestId.current) return
      if (!append) {
        setItems([])
        setCounts(null)
        if (rangeId !== null && rangeRequest.current === rangeId) setMarkAllRange({ state: 'error', viewKey })
      }
      const message = loadFailureNoticeForRole(caught, '通知', roleRef.current, 'store')
      lastListFailure.current = message
      setLoadError(caught)
      setError(message)
    } finally {
      if (id === requestId.current) setLoading(false)
    }
  }, [accountLoading, filter, selectedAccountId])

  useEffect(() => {
    void load(0, false)
    return () => { requestId.current += 1 }
  }, [load])
  const loadRef = useRef(load)
  loadRef.current = load

  /*
   * WEB071：既読の楽観更新の「戻す」「読み直す」は、押したときのアカウント・分類に結ぶ。
   * 失敗が届くまでに別のアカウントへ移っていたら、前の一覧・数で今の一覧を巻き戻さない。
   */
  const sameView = (key: string, generation: number, request: number) => viewKeyRef.current === key && viewGeneration.current === generation && requestId.current === request

  /*
   * 1件の既読がすべて終わってから、一覧・数・範囲を1回の読み取りで読み直す。
   * 範囲だけを読み直すと、その間に届いた通知が範囲には入るのに画面の数と一覧には出ず、見えない通知まで既読にしてしまう。
   */
  const refreshMarkAllRange = async () => {
    if (!selectedAccountId) return
    const viewKey = viewKeyRef.current
    const generation = viewGeneration.current
    const rangeKey = rangeKeyNow()
    const id = ++rangeRequest.current
    const isCurrent = () => viewKeyRef.current === viewKey && viewGeneration.current === generation && rangeRequest.current === id
    const before = rangeEntryRef.current
    setMarkAllRange({ state: 'loading' })
    while (pendingMarksRef.current.size > 0) await Promise.allSettled([...pendingMarksRef.current])
    if (!isCurrent()) return
    if (markSucceededRef.current || before.state !== 'ready' || before.viewKey !== rangeKey) void loadRef.current(0, false)
    else setMarkAllRange(before)
  }

  const refreshRangeRef = useRef(refreshMarkAllRange)
  refreshRangeRef.current = refreshMarkAllRange

  /* 既読は押した瞬間に画面へ反映し、裏で保存する。失敗したら未読へ戻してやり直せる知らせ。 */
  const markRead = (item: NotificationCenterItem) => {
    if (!canMarkRead || !selectedAccountId || item.isRead || markingIdsRef.current.has(item.id)) return
    const accountId = selectedAccountId
    const viewKey = viewKeyRef.current
    const generation = viewGeneration.current
    const request = requestId.current
    const isCurrent = () => sameView(viewKey, generation, request)
    markingIdsRef.current.add(item.id)
    /* 送信は一呼吸おいて始まるので、終わりの印はここで作る。 */
    let settle: () => void = () => {}
    const settled = new Promise<void>((resolve) => { settle = resolve })
    pendingMarksRef.current.add(settled)
    const apply = (isRead: boolean) => {
      if (!isCurrent()) return
      setItems((current) => current.map((row) => (row.id === item.id ? { ...row, isRead } : row)))
      setCounts((current) =>
        current ? { ...current, unread: Math.max(0, current.unread + (isRead ? -1 : 1)) } : current,
      )
    }
    apply(true)
    void refreshMarkAllRange()
    runOptimistic({
      isCurrent,
      request: () => api.notifications.center.markRead(item.id, accountId)
        .then((response) => { if (response?.success !== false) markSucceededRef.current = true; return response })
        .finally(() => { markingIdsRef.current.delete(item.id) }),
      /* 失敗で戻す・知らせるが済んでから終わりの印を出す（その後に一覧を読み直す）。 */
      onSettled: () => {
        pendingMarksRef.current.delete(settled)
        settle()
      },
      revert: () => apply(false),
      failureMessage: '通知を既読にできませんでした。',
      retry: () => markRead(item),
    })
  }

  const openNotification = (item: NotificationCenterItem) => {
    markRead(item)
    router.push(notificationDestination(item, destinationContext))
  }

  /*
   * まとめて既読は、読んだ範囲をそのまま送る（範囲より後に届いた通知は未読のまま）。押した瞬間に画面へ反映し、
   * 通ったら読み直す。数が変わっていたら戻して読み直し、押し直してもらう。ほかの失敗は戻して知らせる。
   */
  const markAllRead = async () => {
    const range = markAllRange.scope
    if (!canMarkRead || !selectedAccountId || !counts || counts.unread === 0 || markingAllRef.current || markAllRange.state !== 'ready' || !range) return
    const accountId = selectedAccountId
    const viewKey = viewKeyRef.current
    const generation = viewGeneration.current
    const request = requestId.current
    const isCurrent = () => sameView(viewKey, generation, request)
    const beforeItems = items
    const beforeCounts = counts
    const category = markAllCategoryForTab(filter)
    markingAllRef.current = true
    setMarkingAll(true)
    setRangeChanged(false)
    setItems((current) => current.map((row) => ({ ...row, isRead: true })))
    setCounts((current) => (current ? { ...current, unread: Math.max(0, current.unread - range.expectedCount) } : current))
    try {
      const outcome = (await sendMarkAllRead([{ accountId, scope: range }], category)).get(accountId)
      if (!isCurrent()) return
      if (outcome === 'done') { void load(0, false); return }
      setItems(beforeItems)
      setCounts(beforeCounts)
      if (outcome === 'changed') {
        setRangeChanged(true)
        void load(0, false)
        return
      }
      notifyToast('通知をまとめて既読にできませんでした。', {
        tone: 'error',
        actionLabel: 'もう一度',
        onAction: () => { if (isCurrent()) void markAllReadRef.current() },
      })
    } finally {
      markingAllRef.current = false
      if (viewKeyRef.current === viewKey && viewGeneration.current === generation) setMarkingAll(false)
    }
  }
  const markAllReadRef = useRef(markAllRead)
  markAllReadRef.current = markAllRead
  const markAllReason = counts && counts.unread > 0 ? markAllRangeReason(markAllRange.state) : undefined

  const filters = NOTIFICATION_TABS.map((tab) => ({ id: tab.value, label: tab.label, count: counts ? notificationTabCount(counts, tab.value) : null }))
  const total = counts ? notificationTabCount(counts, filter) : 0
  const hasMore = items.length < total
  const listFailed = loadError !== null && items.length === 0
  const listFailure = loadError !== null ? loadFailureCopyForRole(loadError, '通知', role, 'store') : null

  return (
    <ListPage
      boardId="y8QQV"
      title="通知"
      help="musubo からの通知です。運用の異常、メンテナンス、新しい版の知らせが届きます。"
      actions={canMarkRead ? (
        <Button variant="secondary" busy={markingAll} busyLabel="処理中…" widthReserve="idle" onClick={() => { void markAllRead() }} disabled={!counts || counts.unread === 0 || markAllRange.state !== 'ready'} disabledReason={markAllReason}>
          <CheckCheck aria-hidden="true" className={styles.buttonIcon} />
          {filter === 'system' ? 'この分類をすべて既読にする' : 'すべて既読にする'}
        </Button>
      ) : undefined}
    >
      <div className={styles.body}>
        <Tabs
          size="notification"
          label="通知の種類"
          items={filters.map((entry) => ({
            // 絵は「すべて 6」を1つの文字で描く。数が取れないうちは名前だけ。
            label: entry.count === null ? entry.label : `${entry.label} ${entry.count}`,
            current: filter === entry.id,
            onClick: () => selectFilter(entry.id),
          }))}
        />

        {rangeChanged ? <Notice tone="warn" role="status" message={MARK_ALL_CHANGED_NOTICE} /> : null}

        {error && !listFailed ? (
          <Notice
            tone="danger"
            message={error}
            action={loadError !== null && listFailure?.retryable ? (
              <Button type="button" variant="text" busyLabel="読み込んでいます…" widthReserve="idle" onClick={() => load(0, false)}>もう一度読み込む</Button>
            ) : undefined}
          />
        ) : null}

        <Card padding="rows" surface="inset" overflow="hidden" aria-label="通知一覧">
          {listFailed ? (
            <ListState
              kind="error"
              error={loadError ?? undefined}
              forbiddenDescription={forbiddenMessageForRole(role, 'store', { error: loadError })}
              onRetry={listFailure?.retryable ? () => load(0, false) : undefined}
            />
          ) : items.length === 0 && !loading ? (
            <ListState
              kind="empty"
              title={filter === 'unread' ? '未読の通知はありません' : filter === 'system' ? 'システムの通知はありません' : '通知はまだありません'}
              description="通知が届くと、ここに並びます。"
            />
          ) : (
            <ul className={styles.list}>
              {orderedItems.map((item) => (
                <li key={item.id} className={styles.item} data-unread={!item.isRead} data-token-notice={isLineTokenNotification(item) || undefined}>
                  <Link
                    href={notificationDestination(item, destinationContext)}
                    className={styles.row}
                    onClick={() => markRead(item)}
                    title={item.body || undefined}
                  >
                    <span className={styles.icon} data-category={isSystemNotification(item) ? 'error' : 'update'} aria-hidden="true">
                      {isSystemNotification(item) ? <TriangleAlert /> : <Sparkles />}
                    </span>
                    <span className={styles.text}>
                      <span className={styles.titleLine}>
                        <span className={styles.title}>{item.title}</span>
                        {!item.isRead ? <span className={styles.dot} aria-hidden="true" /> : null}
                        {!item.isRead ? <span className="sr-only">（未読）</span> : null}
                      </span>
                      {isLineTokenNotification(item) && item.body ? <span className={styles.noticeBody}>{item.body}</span> : null}
                      <span className={styles.time} title={formatDateTime(item.createdAt, '日時不明')}>{formatRelative(item.createdAt, undefined, '日時不明')}</span>
                    </span>
                    <TextLinkLabel className={styles.go}>{notificationLinkLabel(item, destinationContext)}</TextLinkLabel>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {loading ? <p className={styles.loading}>{STATE_TEXT.loading}…</p> : null}
        </Card>

        <div className={styles.foot}>
          <p className={styles.note}>
            {counts?.unread === 0 && !loading && !listFailed
              ? '未読の通知はありません。'
              : canMarkRead ? '未読は青い点と太字。押すと既読になり、行の右から関係する画面へ移れます' : '未読は青い点と太字。押すと関係する画面へ移れます'}
          </p>
          <TextLink href="/line-notifications?tab=operator">通知設定</TextLink>
        </div>

        {hasMore ? (
          <div className={styles.more}>
            <Button variant="secondary" busy={loading && items.length > 0} busyLabel="読み込んでいます…" widthReserve="idle" onClick={() => load(items.length, true)} disabled={loading}>
              さらに読み込む（残り {total - items.length} 件）
            </Button>
          </div>
        ) : null}
      </div>
    </ListPage>
  )
}
