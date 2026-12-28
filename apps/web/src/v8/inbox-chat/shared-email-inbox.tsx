'use client'
import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { fetchApi } from '@/lib/api'
import { useStaffIdentity, effectiveStaffRole } from '@/lib/staff-role'
import { readPermissionSessionSnapshot } from '@/lib/session-snapshot'
import { INBOX_READ_REFRESH_EVENT } from '@/lib/events'
import { canEditFeature, canViewFeature } from '@/lib/staff-capability'
import { useListSnapshot } from '@/lib/use-list-snapshot'
import { withRequestTimeout } from '@/lib/request-timeout'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import ListState from '@/components/shared/list-state'
import StatusBadge from '@/components/shared/status-badge'
import EmailThread from '@/components/support/email-thread'
import { InboxChannelRow, InboxChannelRows, InboxListHeader, InboxListHeadline, InboxHistoryButton } from '@/components/shared/inbox-list'
import { InboxPage, InboxListPane, InboxConversationPane } from '@/components/templates/inbox-page'
import { PageTitle } from '@/components/templates/page-frame'
import { usePageTitle } from '@/components/shell/page-chrome'
import { useInboxPanel } from './use-inbox-panel'
import type { EmailInboxItem } from './inbox-model'

/** 統括専用。店の選択ゲートを変更せず、既存の共有メール口と権限を使う。 */
export default function SharedEmailInbox() {
  usePageTitle('共有メール')
  const identity = useStaffIdentity()
  const canView = identity?.accountScope === 'all' && canViewFeature('/chats', effectiveStaffRole(identity))
  if (!identity) return <ListState kind="loading" />
  return canView ? <Suspense fallback={<ListState kind="loading" />}><SharedEmailInboxContent key={identity.id} canEdit={canEditFeature('/chats', effectiveStaffRole(identity))} /></Suspense> : <ListState kind="forbidden" title="共有メールを見る権限がありません" description="統括の担当者に確認してください。" />
}
function SharedEmailInboxContent({ canEdit }: { canEdit: boolean }) {
  const params = useSearchParams()
  const router = useRouter()
  const { narrowDesktop, panesRef } = useInboxPanel()
  const { value: rows, setValue: setRows } = useListSnapshot<EmailInboxItem[]>('shared', [])
  const [readError, setReadError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const threadId = params.get('thread')
  const activeThread = useRef(threadId); activeThread.current = threadId
  const sequence = useRef(0)
  const moreLock = useRef(false)
  const extraPages = useRef(false)
  const loaded = useRef(0)
  const load = useCallback(async (offset = 0, preserve = false) => {
    if (offset && moreLock.current) return
    const request = ++sequence.current
    moreLock.current = true
    setBusy(true); setError('')
    try {
      invalidateApiReads('/api/support/inbox')
      const result = await withRequestTimeout(fetchApi<{ success: boolean; data: { items: EmailInboxItem[]; summary?: { total?: number } } }>(`/api/support/inbox?channel=email&limit=20&offset=${offset}`, { accountId: null }))
      if (request !== sequence.current) return
      if (!result.success || !Array.isArray(result.data?.items)) throw new Error('Invalid inbox')
      const keepExtra = preserve && extraPages.current
      setRows(previous => offset ? Array.from(new Map([...previous, ...result.data.items].map(row => [row.threadId, row])).values())
        : keepExtra ? [...result.data.items, ...previous.filter(old => !result.data.items.some(row => old.threadId === row.threadId))] : result.data.items)
      if (!keepExtra) {
        loaded.current = offset + result.data.items.length
        setHasMore(result.data.items.length > 0 && (result.data.summary?.total !== undefined ? loaded.current < result.data.summary.total : result.data.items.length === 20))
      }
      if (offset) extraPages.current = true
    } catch { if (request === sequence.current) setError('共有メールを読み込めませんでした。件数は分かりません。') }
    finally { if (request === sequence.current) { setBusy(false); moreLock.current = false } }
  }, [setRows])
  useEffect(() => { void load(); return () => { sequence.current++ } }, [load])
  const opened = async () => {
    if (!threadId || !canEdit || readPermissionSessionSnapshot()?.impersonation?.mode === 'read') return
    const openedId = threadId
    setReadError('')
    try {
      const result = await withRequestTimeout(fetchApi<{ success: boolean }>(`/api/support/email/threads/${encodeURIComponent(threadId)}/read`, { method: 'POST', body: '{}', accountId: null }))
      if (!result.success) throw new Error('Read failed')
      setRows(previous => previous.map(row => row.threadId === threadId ? { ...row, isUnread: false } : row))
      window.dispatchEvent(new Event(INBOX_READ_REFRESH_EVENT))
    } catch { if (activeThread.current === openedId) setReadError('既読を保存できませんでした。会話を開き直してください。') }
  }
  const back = () => router.replace('/hq/inbox')
  return <InboxPage boardId="eovoG" composed notice={readError ? <Notice tone="warn" message={readError} /> : undefined} elementRef={panesRef} narrowMode={narrowDesktop ? threadId ? 'detail' : 'list' : undefined} narrowBack={<Button onClick={back}>‹ 一覧を表示</Button>}>
    <InboxListPane selected={Boolean(threadId)}><InboxListHeader><InboxListHeadline><PageTitle>共有メール</PageTitle></InboxListHeadline></InboxListHeader><InboxChannelRows>
      {error ? <Notice tone="danger" message={error} action={<Button variant="text" size="inline" busyLabel="読み込んでいます…" widthReserve="idle" onClick={() => load(0, true)}>もう一度読み込む</Button>} /> : null}
      {busy && !rows.length ? <ListState kind="loading" /> : null}
      {!busy && !error && !rows.length ? <ListState kind="empty" title="まだ共有メールはありません" description="共有の窓口にメールが届くとここに出ます。" /> : null}
      {rows.map(row => <InboxChannelRow key={row.threadId} name={row.customerName} preview={row.subject || row.preview} at={row.lastMessageAt || row.lastIncomingAt} unread={row.isUnread} badge={<StatusBadge dot={false}>共有メール</StatusBadge>} selected={threadId === row.threadId} onClick={() => router.replace(`/hq/inbox?thread=${encodeURIComponent(row.threadId)}`)} />)}
      {hasMore ? <InboxHistoryButton context="list" busy={busy} onClick={() => void load(loaded.current)}>さらに読み込む</InboxHistoryButton> : null}
    </InboxChannelRows></InboxListPane>
    <InboxConversationPane selected={Boolean(threadId)}>{threadId ? <EmailThread key={threadId} threadId={threadId} onBack={back} onOpened={() => void opened()} onChanged={() => void load(0, true)} /> : <ListState kind="empty" title="会話を選んでください" description="統括の共有メールをここで確認できます。" />}</InboxConversationPane>
  </InboxPage>
}
