'use client'

import { Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Mail } from 'lucide-react'
import { ApiError, fetchApi } from '@/lib/api'
import { formatListRecent, formatListRecentTitle, formatNumber } from '@/lib/format'
import { canOperateHqMail, canViewHqMail } from '@/lib/hq-mail-access'
import { withRequestTimeout } from '@/lib/request-timeout'
import { SEARCH_QUERY_MAX_LENGTH, clampSearchQuery } from '@/lib/search-query'
import { readPermissionSessionSnapshot, SESSION_SNAPSHOT_CHANGED } from '@/lib/session-snapshot'
import { useStaffIdentity, useStaffRole } from '@/lib/staff-role'
import Avatar from '@/components/shared/avatar'
import Button from '@/components/shared/button'
import CloseButton from '@/components/shared/close-button'
import { InboxEmailHeading, InboxInfoBackdrop } from '@/components/shared/inbox-content'
import { INBOX_LIST_BATCH_LIMIT, InboxHistoryButton, InboxListHeader, InboxListHeadline, InboxListRow, InboxListSearch } from '@/components/shared/inbox-list'
import ListState from '@/components/shared/list-state'
import { ListToolbarSearchSlot } from '@/components/shared/list-toolbar'
import Notice from '@/components/shared/notice'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import ReadOnlyNotice from '@/components/shared/read-only-notice'
import { DelayedSkeleton, SkeletonRow } from '@/components/shared/skeleton'
import StatusBadge from '@/components/shared/status-badge'
import { SUPPORT_STATUS_TONES } from '@/components/shared/status-pill'
import { Tabs } from '@/components/shared/tabs'
import TargetMissing from '@/components/shared/target-missing'
import EmailThread from '@/components/support/email-thread'
import { STATUS_WORD } from '@/components/chats/friend-info-status'
import { usePageTitle } from '@/components/shell/page-chrome'
import { InboxConversationPane, InboxListPane, InboxPage, InboxSummaryPane } from '@/components/templates/inbox-page'
import { PageFrame, PageHeading, PageTitle } from '@/components/templates/page-frame'
import styles from './hq-mail.module.css'

type HqMailStatus = 'all' | 'unread' | 'in_progress' | 'on_hold' | 'resolved'

export type HqMailItem = {
  id: string
  threadId: string
  channel: 'email'
  customerName: string
  customerIdentifier: string
  subject: string
  preview: string
  status: Exclude<HqMailStatus, 'all'>
  revision: number
  assignedStaffId: string | null
  assignedStaffName: string | null
  lastMessageAt: string
  lastIncomingAt: string
  lastOutgoingAt: string | null
  isUnread: boolean
}

type HqMailCounts = {
  all: number
  reply: number
  overdue: number
  byStatus: {
    unread: number
    in_progress: number
    on_hold: number
    resolved: number
  }
}

const STATUS_TABS: ReadonlyArray<{ key: HqMailStatus; label: string }> = [
  { key: 'all', label: 'すべて' },
  { key: 'unread', label: '未対応' },
  { key: 'in_progress', label: '対応中' },
  { key: 'on_hold', label: '保留' },
  { key: 'resolved', label: '対応済み' },
]

const subscribeSession = (listener: () => void) => {
  window.addEventListener(SESSION_SNAPSHOT_CHANGED, listener)
  return () => window.removeEventListener(SESSION_SNAPSHOT_CHANGED, listener)
}
const readsImpersonation = () => readPermissionSessionSnapshot()?.impersonation?.mode === 'read'

function buildHqMailQuery(options: { status: HqMailStatus; query: string; limit: number; offset: number }): string {
  return new URLSearchParams({
    status: options.status,
    limit: String(options.limit),
    ...(options.offset > 0 ? { offset: String(options.offset) } : {}),
    ...(options.query ? { q: options.query } : {}),
  }).toString()
}

function HqMailForbidden() {
  return (
    <PageFrame kind="detail">
      <PageHeading title="共有メール" />
      <TargetMissing
        kind="forbidden"
        title="この画面を見る権限がありません"
        description="共有メールは統括の権限があるメンバーだけが見られます。"
        backHref="/hq"
        backLabel="統括トップへ"
      />
    </PageFrame>
  )
}

function HqMailScreenInner() {
  usePageTitle('共有メール')
  const router = useRouter()
  const params = useSearchParams()
  const identity = useStaffIdentity()
  const staffRole = useStaffRole()
  const readingImpersonation = useSyncExternalStore(subscribeSession, readsImpersonation, () => false)

  const canView = canViewHqMail(identity)
  const canOperate = canOperateHqMail(identity, readingImpersonation)
  const operateLockReason = staffRole === null || canOperate
    ? undefined
    : readingImpersonation
      ? PERMISSION_LOCK_REASON.impersonation
      : PERMISSION_LOCK_REASON.viewer

  const initialStatus = (params.get('status') ?? '').trim() as HqMailStatus
  const [statusFilter, setStatusFilter] = useState<HqMailStatus>(
    STATUS_TABS.some((tab) => tab.key === initialStatus) ? initialStatus : 'all',
  )
  const [searchInput, setSearchInput] = useState(() => (params.get('q') ?? '').slice(0, SEARCH_QUERY_MAX_LENGTH))
  const [debouncedQuery, setDebouncedQuery] = useState(() => (params.get('q') ?? '').trim().slice(0, SEARCH_QUERY_MAX_LENGTH))
  const [items, setItems] = useState<HqMailItem[]>([])
  const [counts, setCounts] = useState<HqMailCounts | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [forbidden, setForbidden] = useState(false)
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null)
  const [deepLinkNotice, setDeepLinkNotice] = useState('')
  const [showInfoPanel, setShowInfoPanel] = useState(false)
  const [narrowDesktop, setNarrowDesktop] = useState(false)
  const [narrowList, setNarrowList] = useState(true)
  const [listCompletedKey, setListCompletedKey] = useState<string | null>(null)
  const requestSeqRef = useRef(0)
  const countsSeqRef = useRef(0)
  const deepLinkThread = (params.get('thread') ?? '').trim()

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(clampSearchQuery(searchInput.trim())), 250)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(max-width: 1099px)')
    const sync = () => setNarrowDesktop(media.matches)
    sync()
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [])

  const filterKey = JSON.stringify([statusFilter, debouncedQuery])

  const loadList = useCallback(async (offset = 0, append = false) => {
    if (!canView) return
    const seq = append ? requestSeqRef.current : ++requestSeqRef.current
    if (append) {
      setLoadingMore(true)
    } else {
      setLoading(true)
      setLoadError('')
      setHasMore(false)
    }
    try {
      const res = await withRequestTimeout(fetchApi<{
        success: boolean
        data: { items: HqMailItem[]; summary?: { total: number } }
      }>(`/api/hq/mail?${buildHqMailQuery({ status: statusFilter, query: debouncedQuery, limit: INBOX_LIST_BATCH_LIMIT, offset })}`))
      if (requestSeqRef.current !== seq) return
      if (!res.success || !res.data || !Array.isArray(res.data.items)) {
        setLoadError('共有メールを読み込めませんでした。時間をおいて、もう一度お試しください。')
        return
      }
      setForbidden(false)
      setLoadError('')
      const rows = res.data.items
      if (append) {
        setItems((prev) => {
          const seen = new Set(prev.map((item) => item.id))
          return [...prev, ...rows.filter((row) => !seen.has(row.id))]
        })
        setHasMore(offset + rows.length < (res.data.summary?.total ?? offset + rows.length))
      } else {
        setItems(rows)
        setHasMore(rows.length >= INBOX_LIST_BATCH_LIMIT && rows.length < (res.data.summary?.total ?? rows.length + 1))
      }
    } catch (caught) {
      if (requestSeqRef.current !== seq) return
      if (caught instanceof ApiError && caught.status === 403) {
        setForbidden(true)
        setCounts(null)
        setSelectedThreadId(null)
        return
      }
      setLoadError('共有メールを読み込めませんでした。時間をおいて、もう一度お試しください。')
    } finally {
      if (requestSeqRef.current === seq) {
        if (append) setLoadingMore(false)
        else {
          setLoading(false)
          setListCompletedKey(filterKey)
        }
      }
    }
  }, [canView, statusFilter, debouncedQuery, filterKey])

  const loadCounts = useCallback(async () => {
    if (!canView) return
    const seq = ++countsSeqRef.current
    try {
      const query = new URLSearchParams({
        status: statusFilter,
        ...(debouncedQuery ? { q: debouncedQuery } : {}),
      }).toString()
      const res = await withRequestTimeout(fetchApi<{ success: boolean; data: HqMailCounts }>(`/api/hq/mail/counts?${query}`))
      if (countsSeqRef.current !== seq) return
      if (res.success && res.data && res.data.byStatus && typeof res.data.byStatus === 'object') {
        setCounts(res.data)
      } else {
        setCounts(null)
      }
    } catch (caught) {
      if (countsSeqRef.current !== seq) return
      if (caught instanceof ApiError && caught.status === 403) {
        setForbidden(true)
        setCounts(null)
        return
      }
      setCounts(null)
    }
  }, [canView, statusFilter, debouncedQuery])

  useEffect(() => {
    if (!canView) return
    void loadList(0, false)
    void loadCounts()
  }, [canView, loadList, loadCounts])

  useEffect(() => {
    if (!deepLinkThread || !canView) return
    if (listCompletedKey !== filterKey) return
    if (loadError) {
      setSelectedThreadId(null)
      setDeepLinkNotice('共有メールの一覧を読み込めなかったため開けませんでした。')
      return
    }
    const found = items.some((item) => item.threadId === deepLinkThread)
    if (found) {
      setDeepLinkNotice('')
      setSelectedThreadId(deepLinkThread)
      setNarrowList(false)
    } else {
      setSelectedThreadId(null)
      setDeepLinkNotice('指定された共有メールは現在の条件で見つかりませんでした。')
    }
  }, [deepLinkThread, canView, listCompletedKey, filterKey, loadError, items])

  if (staffRole !== null && (!canView || forbidden)) {
    return <HqMailForbidden />
  }

  const hasFilters = statusFilter !== 'all' || searchInput.trim() !== ''
  const totalAllCount = counts?.byStatus
    ? counts.byStatus.unread + counts.byStatus.in_progress + counts.byStatus.on_hold + counts.byStatus.resolved
    : undefined

  const countForTab = (key: HqMailStatus): number | undefined => {
    if (!counts?.byStatus) return undefined
    if (key === 'all') return totalAllCount
    return counts.byStatus[key]
  }

  const selectThread = (threadId: string) => {
    setDeepLinkNotice('')
    setSelectedThreadId(threadId)
    setNarrowList(false)
    if (deepLinkThread) {
      const next = new URLSearchParams(params.toString())
      next.delete('thread')
      const suffix = next.toString()
      router.replace(suffix ? `/hq/mail?${suffix}` : '/hq/mail')
    }
    if (!canOperate) return
    setItems((prev) => prev.map((item) => (item.threadId === threadId ? { ...item, isUnread: false } : item)))
    void fetchApi(`/api/hq/mail/threads/${encodeURIComponent(threadId)}/read`, { method: 'POST' }).catch(() => undefined)
  }

  const clearFilters = () => {
    setStatusFilter('all')
    setSearchInput('')
    setDebouncedQuery('')
  }

  const selectedMail = selectedThreadId ? items.find((item) => item.threadId === selectedThreadId) ?? null : null
  const narrowMode = narrowDesktop ? (deepLinkNotice ? 'detail' : narrowList || !selectedThreadId ? 'list' : 'detail') : undefined
  const now = Date.now()

  return (
    <div className={styles.wrap}>
      {staffRole !== null && !canOperate ? <ReadOnlyNotice scope="hq" /> : null}
      <InboxPage
        composed
        narrowMode={narrowMode}
        narrowBack={<Button onClick={() => setNarrowList(true)}>‹ 一覧を表示</Button>}
      >
        <InboxListPane selected={Boolean(selectedThreadId)}>
          <InboxListHeader aria-label="共有メールの絞り込み">
            <InboxListHeadline>
              <PageTitle>共有メール</PageTitle>
              {counts ? (
                <span className="text-ink-faint text-xs tabular-nums" data-hq-mail-total="">
                  {formatNumber(counts.all)} 件
                </span>
              ) : null}
            </InboxListHeadline>
            <Tabs
              label="対応状況"
              size="compact"
              items={STATUS_TABS.map((tab) => ({
                label: tab.label,
                count: countForTab(tab.key),
                current: statusFilter === tab.key,
                onClick: () => setStatusFilter(tab.key),
              }))}
            />
          </InboxListHeader>
          <InboxListSearch>
            <ListToolbarSearchSlot
              flexible
              search={{
                value: searchInput,
                onChange: (value) => setSearchInput(clampSearchQuery(value)),
                maxLength: SEARCH_QUERY_MAX_LENGTH,
                placeholder: '名前・メールアドレス・件名・本文で探す',
                label: '共有メールを検索',
              }}
            />
          </InboxListSearch>
          <div data-inbox-list-scroller="" className="flex-1 overflow-y-auto">
            {loadError ? (
              <Notice
                tone="danger"
                role="alert"
                action={<Button size="field" onClick={() => { void loadList(0, false); void loadCounts() }}>もう一度読み込む</Button>}
              >
                {loadError}
              </Notice>
            ) : loading || listCompletedKey !== filterKey ? (
              <div role="status" aria-busy="true" data-inbox-list-state="loading">
                <span className="sr-only">共有メールを読み込んでいます…</span>
                <DelayedSkeleton
                  loading
                  skeleton={
                    <div aria-hidden="true">
                      {[0, 1, 2, 3, 4].map((row) => <SkeletonRow key={row} />)}
                    </div>
                  }
                />
              </div>
            ) : items.length === 0 ? (
              <ListState
                kind="empty"
                emptyPreset={hasFilters ? 'filtered' : 'readonly'}
                icon={<Mail aria-hidden="true" size={20} />}
                title={hasFilters ? '条件に一致する共有メールがありません' : '共有メールはまだありません'}
                description={hasFilters ? '条件を変えるか、絞り込みを外してください。' : '問い合わせメールが届くとここに出ます。'}
                action={hasFilters ? <Button onClick={clearFilters}>絞り込みを外す</Button> : undefined}
              />
            ) : (
              <>
                {items.map((item) => (
                  <div key={item.id} className="border-b border-hairline">
                    <InboxListRow
                      selected={selectedThreadId === item.threadId}
                      onClick={() => selectThread(item.threadId)}
                    >
                      <div className={`flex items-start gap-3 ${styles.rowInner}`}>
                        <div className="relative shrink-0">
                          <Avatar name={item.customerName} size={34} />
                          {item.isUnread ? (
                            <span
                              className={`border-canvas bg-danger absolute -top-0.5 -right-0.5 h-3 w-3 rounded-pill border-2 ${styles.unreadDot}`}
                              aria-label="未読"
                            />
                          ) : null}
                        </div>
                        <div className={styles.rowColumns}>
                          <div className={styles.rowMain}>
                            <p className={`text-ink truncate text-sm ${item.isUnread ? 'font-semibold' : 'font-medium'}`}>
                              {item.customerName}
                            </p>
                            <div className={`mt-1 flex items-start justify-between gap-2 ${styles.rowLine}`}>
                              <p className={`text-ink-faint min-w-0 flex-1 text-xs leading-4 ${styles.rowPreview}`} title={item.subject || item.preview}>
                                {item.subject || item.preview}
                              </p>
                            </div>
                            <div className={`mt-1 flex items-center gap-2 ${styles.rowLine} ${styles.rowMeta}`}>
                              <span className="text-ink-faint truncate text-xs">
                                {`担当：${item.assignedStaffName ?? '未割り当て'}`}
                              </span>
                            </div>
                          </div>
                          <div className={styles.rowAside}>
                            <span
                              className={styles.rowTime}
                              data-unread={item.isUnread || undefined}
                              title={formatListRecentTitle(item.lastIncomingAt, { now }) || undefined}
                            >
                              {formatListRecent(item.lastIncomingAt, { now })}
                            </span>
                            <StatusBadge data-status-pill="" tone={SUPPORT_STATUS_TONES[item.status]}>
                              {STATUS_WORD[item.status]}
                            </StatusBadge>
                          </div>
                        </div>
                      </div>
                    </InboxListRow>
                  </div>
                ))}
                {hasMore ? (
                  <InboxHistoryButton
                    context="list"
                    busy={loadingMore}
                    onClick={() => { void loadList(items.length, true) }}
                  >
                    メールの続きを読み込む
                  </InboxHistoryButton>
                ) : null}
              </>
            )}
          </div>
        </InboxListPane>

        <InboxConversationPane data-inbox-v4="talk-pane" selected={Boolean(selectedThreadId)}>
          {selectedThreadId ? (
            <EmailThread
              threadId={selectedThreadId}
              apiBasePath="/api/hq/mail"
              operatorsPath="/api/hq/mail/operators"
              lockedReason={operateLockReason}
              onBack={() => { setSelectedThreadId(null); setNarrowList(true) }}
              customerInfoOpen={showInfoPanel}
              onOpenCustomerInfo={() => setShowInfoPanel(true)}
              onCloseCustomerInfo={() => setShowInfoPanel(false)}
              onChanged={() => {
                void loadList(0, false)
                void loadCounts()
              }}
            />
          ) : deepLinkNotice ? (
            <ListState
              kind="empty"
              emptyPreset="readonly"
              title="共有メールを開けませんでした"
              description={deepLinkNotice}
              action={<Button onClick={() => { setDeepLinkNotice(''); router.replace('/hq/mail') }}>一覧へ戻る</Button>}
            />
          ) : (
            <ListState
              kind="empty"
              emptyPreset="readonly"
              icon={<Mail aria-hidden="true" size={20} />}
              title="共有メールを選ぶと、ここに本文が表示されます"
              description={counts && counts.reply > 0
                ? `未対応 ${formatNumber(counts.reply)} 件・1時間以上待ち ${formatNumber(counts.overdue)} 件`
                : '左の一覧からメールを選んで確認してください。'}
            />
          )}
        </InboxConversationPane>

        {showInfoPanel && selectedMail ? (
          <>
            <InboxInfoBackdrop wide={!narrowDesktop} onMouseDown={() => setShowInfoPanel(false)} />
            <InboxSummaryPane wide={!narrowDesktop} data-inbox-v4="customer-panel" aria-label="顧客情報" tabIndex={-1}>
              {narrowDesktop ? (
                <CloseButton
                  size="compact"
                  className="absolute top-3 right-3 z-10"
                  onClick={() => setShowInfoPanel(false)}
                  aria-label="顧客情報を閉じる"
                />
              ) : null}
              <div className="flex h-full w-full flex-col overflow-hidden bg-canvas">
                <InboxEmailHeading>
                  <p className="text-ink text-sm font-bold">顧客情報</p>
                  <p className="text-ink-faint mt-0.5 truncate text-micro">共有メールの送信者を確認できます</p>
                </InboxEmailHeading>
                <div className="flex-1 divide-y divide-hairline overflow-y-auto">
                  <section className="px-5 py-4">
                    <p className="text-ink text-xs font-medium">基本情報</p>
                    <dl className="mt-2 space-y-2 text-xs">
                      <div className="flex items-start justify-between gap-3">
                        <dt className="text-ink-faint shrink-0">名前</dt>
                        <dd className="text-ink-secondary min-w-0 truncate text-right">{selectedMail.customerName}</dd>
                      </div>
                      <div className="flex items-start justify-between gap-3">
                        <dt className="text-ink-faint shrink-0">メール</dt>
                        <dd className="text-ink-secondary min-w-0 break-all text-right">{selectedMail.customerIdentifier}</dd>
                      </div>
                    </dl>
                  </section>
                </div>
              </div>
            </InboxSummaryPane>
          </>
        ) : null}
      </InboxPage>
    </div>
  )
}

export default function HqMailPage() {
  return (
    <Suspense fallback={<div className="text-ink-faint p-6 text-sm">読み込み中…</div>}>
      <HqMailScreenInner />
    </Suspense>
  )
}
