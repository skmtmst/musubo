'use client'
import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { ListFilter } from 'lucide-react'
import { fetchApi } from '@/lib/api'
import { useStaffIdentity, effectiveStaffRole } from '@/lib/staff-role'
import { readPermissionSessionSnapshot } from '@/lib/session-snapshot'
import { INBOX_READ_REFRESH_EVENT } from '@/lib/events'
import { canEditFeature, canViewFeature } from '@/lib/staff-capability'
import { withRequestTimeout } from '@/lib/request-timeout'
import { SEARCH_QUERY_MAX_LENGTH } from '@/lib/search-query'
import InboxFilterPanel from '@/components/chats/inbox-filter-panel'
import Button from '@/components/shared/button'
import HelpTip from '@/components/shared/help-tip'
import IconButton from '@/components/shared/icon-button'
import Notice from '@/components/shared/notice'
import ListState from '@/components/shared/list-state'
import SearchField from '@/components/shared/search-field'
import StatusBadge from '@/components/shared/status-badge'
import { SUPPORT_STATUS_LABELS, SUPPORT_STATUS_TONES } from '@/components/shared/status-pill'
import { DelayedSkeleton, SkeletonRow } from '@/components/shared/skeleton'
import { Tabs } from '@/components/shared/tabs'
import EmailThread from '@/components/support/email-thread'
import { INBOX_LOAD_MORE_LABEL, InboxChannelRow, InboxChannelRows, InboxListHeader, InboxListHeadline, InboxListSearch, InboxHistoryButton } from '@/components/shared/inbox-list'
import { InboxListEmpty, InboxListFailure } from '@/components/shared/inbox-list-states'
import { InboxPage, InboxListPane, InboxConversationPane } from '@/components/templates/inbox-page'
import { PageTitle } from '@/components/templates/page-frame'
import { usePageTitle } from '@/components/shell/page-chrome'
import type { StatusFilter } from './inbox-model'
import { InboxSortMenu } from './inbox-sort-menu'
import styles from './list-parts.module.css'
import { useInboxPanel } from './use-inbox-panel'
import { useRelativeClock } from './use-relative-clock'
import { useSharedEmailFilters } from './use-shared-email-filters'
import { useSharedEmailList } from './use-shared-email-list'

const QUICK_TABS = [['all', 'すべて'], ['reply', '要返信'], ['overdue', '1時間以上待ち']] as const

/** 統括専用。店の選択ゲートを変更せず、既存の共有メール口と権限を使う。 */
export default function SharedEmailInbox() {
  usePageTitle('共有メール')
  const identity = useStaffIdentity()
  const canView = identity?.accountScope === 'all' && canViewFeature('/chats', effectiveStaffRole(identity))
  if (!identity) return <ListState kind="loading" />
  return canView ? <Suspense fallback={<ListState kind="loading" />}><SharedEmailInboxContent key={identity.id} canEdit={canEditFeature('/chats', effectiveStaffRole(identity))} /></Suspense> : <ListState kind="forbidden" title="共有メールを見る権限がありません" description="統括の担当者に確認してください。" />
}

/** 共有メールを担当できる人。絞り込みの候補に使う。 */
function useSharedEmailOperators() {
  const [operators, setOperators] = useState<{ id: string; name: string }[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    setStatus('loading')
    void withRequestTimeout(fetchApi<{ success: boolean; data: { id: string; name: string }[] }>('/api/operators?channel=email', { accountId: null })).then((result) => {
      if (!live) return
      if (!result.success || !Array.isArray(result.data)) { setStatus('error'); return }
      setOperators(result.data); setStatus('ready')
    }, () => { if (live) setStatus('error') })
    return () => { live = false }
  }, [attempt])
  return { operators, status, retry: useCallback(() => setAttempt((value) => value + 1), []) }
}

function SharedEmailInboxContent({ canEdit }: { canEdit: boolean }) {
  const { narrowDesktop, panesRef } = useInboxPanel()
  const { filters, filtered, threadId, searchText, search, update, clear, openThread } = useSharedEmailFilters()
  const list = useSharedEmailList(filters)
  const operators = useSharedEmailOperators()
  const clock = useRelativeClock()
  const filterButtonRef = useRef<HTMLButtonElement>(null)
  const [filterOpen, setFilterOpen] = useState(false)
  const [readError, setReadError] = useState('')
  const activeThread = useRef(threadId); activeThread.current = threadId
  useEffect(() => { setReadError('') }, [threadId])

  const opened = async () => {
    if (!threadId || !canEdit || readPermissionSessionSnapshot()?.impersonation?.mode === 'read') return
    const openedId = threadId
    setReadError('')
    try {
      const result = await withRequestTimeout(fetchApi<{ success: boolean }>(`/api/support/email/threads/${encodeURIComponent(openedId)}/read`, { method: 'POST', body: '{}', accountId: null }))
      if (!result.success) throw new Error('Read failed')
      list.markRead(openedId)
      window.dispatchEvent(new Event(INBOX_READ_REFRESH_EVENT))
    } catch { if (activeThread.current === openedId) setReadError('既読を保存できませんでした。会話を開き直してください。') }
  }
  const back = () => openThread(null)

  return <InboxPage boardId="eovoG" composed notice={readError ? <Notice tone="warn" message={readError} /> : undefined} elementRef={panesRef} narrowMode={narrowDesktop ? threadId ? 'detail' : 'list' : undefined} narrowBack={<Button onClick={back}>‹ 一覧を表示</Button>}>
    <InboxListPane selected={Boolean(threadId)}>
      <InboxListHeader aria-label="共有メールのクイック絞り込み">
        <InboxListHeadline title={<PageTitle>共有メール</PageTitle>} help={<HelpTip label="未読と要返信の説明">{'未読は、自分がまだ読んでいないメールです。赤い丸の数は、その会話で読んでいないメールの数です。要返信は、対応状況が「未対応」の会話です。読んでも対応状況は変わりません。'}</HelpTip>}>
          <IconButton ref={filterButtonRef} variant="plain" className={styles.toolDotWrap} aria-label="絞り込み" aria-description={filtered ? '絞り込みを適用中' : undefined} title={filtered ? '絞り込み（適用中）' : '絞り込み'} onClick={() => setFilterOpen(true)} aria-expanded={filterOpen}>
            <ListFilter aria-hidden size={16} />
            {filtered ? <span aria-hidden="true" className={styles.toolDot} /> : null}
          </IconButton>
          <InboxSortMenu value={filters.sort} onChange={(sort) => update({ sort })} />
        </InboxListHeadline>
        <Tabs label="対応の絞り込み" size="compact" items={QUICK_TABS.map(([id, label]) => ({ label, current: filters.quickFilter === id, onClick: () => update({ quickFilter: id }) }))} />
        <InboxFilterPanel
          anchorRef={filterButtonRef}
          open={filterOpen}
          emailInboxEnabled={false}
          showUnavailableConditions={false}
          value={{ status: filters.status, assignee: filters.assignee, channel: 'email', unreadOnly: filters.unreadOnly, quickFilter: filters.quickFilter }}
          operators={operators.operators}
          operatorsStatus={operators.status}
          onRetryOperators={operators.retry}
          assigneeUnreadStatus="unsupported"
          onChange={(next) => update({ status: next.status as StatusFilter, assignee: next.assignee, unreadOnly: next.unreadOnly, quickFilter: next.quickFilter ?? 'all' })}
          onReset={clear}
          onClose={() => setFilterOpen(false)}
        />
      </InboxListHeader>
      <InboxListSearch>
        <SearchField value={searchText} onChange={search} onClear={() => search('')} maxLength={SEARCH_QUERY_MAX_LENGTH} placeholder="名前・メールアドレス・内容で探す" aria-label="名前・メールアドレス・内容で検索" />
      </InboxListSearch>
      <InboxChannelRows>
        <InboxListFailure failed={list.failed ? ['email'] : []} shown={['email']} onRetry={() => void list.retry()} />
        {list.loading ? <div role="status" aria-busy="true" data-inbox-list-state="loading">
          <span className="sr-only">共有メールを読み込んでいます…</span>
          <DelayedSkeleton loading skeleton={<div aria-hidden="true">{[0, 1, 2, 3, 4, 5].map((row) => <SkeletonRow key={row} />)}</div>} />
        </div> : null}
        {!list.loading && !list.failed && !list.rows.length ? filtered
          ? <InboxListEmpty channel="email" filtered onClear={clear} />
          : <ListState kind="empty" emptyPreset="readonly" title="まだ共有メールはありません" description="共有の窓口にメールが届くとここに出ます。" /> : null}
        {list.rows.map((row) => <InboxChannelRow
          key={row.threadId} name={row.customerName} preview={row.subject || row.preview} at={row.lastMessageAt || row.lastIncomingAt} now={clock}
          unread={row.isUnread} unreadCount={row.unreadCount}
          badge={<span className={`text-ink-faint truncate text-xs ${styles.rowAssignee}`}>{`担当：${row.assignedStaffName ?? '未割り当て'}`}</span>}
          status={<StatusBadge tone={SUPPORT_STATUS_TONES[row.status]}>{SUPPORT_STATUS_LABELS[row.status]}</StatusBadge>}
          selected={threadId === row.threadId} onClick={() => openThread(row.threadId)}
        />)}
        {list.hasMore ? <InboxHistoryButton context="list" busy={list.loadingMore} onClick={() => void list.more()}>{INBOX_LOAD_MORE_LABEL}</InboxHistoryButton> : null}
      </InboxChannelRows>
    </InboxListPane>
    <InboxConversationPane selected={Boolean(threadId)}>{threadId ? <EmailThread key={threadId} threadId={threadId} onBack={back} onOpened={() => void opened()} onChanged={() => void list.reload()} /> : <ListState kind="empty" title="会話を選んでください" description="統括の共有メールをここで確認できます。" />}</InboxConversationPane>
  </InboxPage>
}
