'use client'
import { useEffect, useRef, useState } from 'react'
import type { AccountEmailConnection, AccountEmailInboxItem } from '@line-crm/shared'
import { useRouter, useSearchParams } from 'next/navigation'
import { api } from '@/lib/api'
import { useAccount } from '@/contexts/account-context'
import { useStaffRole } from '@/lib/staff-role'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import ListState from '@/components/shared/list-state'
import InboxChannelBadge from '@/components/shared/inbox-channel-badge'
import { InboxChannelRow, InboxChannelRows } from '@/components/shared/inbox-list'
import { InboxListHeader, InboxListHeadline, InboxHistoryButton } from '@/components/shared/inbox-list'
import { InboxPage, InboxListPane, InboxConversationPane } from '@/components/templates/inbox-page'
import { PageTitle } from '@/components/templates/page-frame'
import { InboxChannelTabs } from './inbox-channel-tabs'
import { InboxChannelSetupGuide } from './inbox-empty-guide'
import { useInboxPanel } from './use-inbox-panel'
import { storeEmailKey, useStoreEmailInbox } from './use-store-email-inbox'
import StoreEmailThread from './store-email-thread'
import { withRequestTimeout } from '@/lib/request-timeout'

export default function StoreEmailInbox() {
  const { selectedAccountId, loading } = useAccount()
  const params = useSearchParams()
  const router = useRouter()
  const previousAccount = useRef(selectedAccountId)
  useEffect(() => {
    if (!previousAccount.current) { previousAccount.current = selectedAccountId; return }
    if (previousAccount.current === selectedAccountId) return
    previousAccount.current = selectedAccountId
    const query = new URLSearchParams(params.toString()); query.delete('thread'); query.delete('source'); router.replace(`/chats?${query}`)
  }, [selectedAccountId, params, router])
  if (loading) return <ListState kind="loading" />
  if (!selectedAccountId) return <ListState kind="empty" title="LINE公式アカウントを選んでください" description="メールを確認する店を選んでください。" />
  return <StoreEmailInboxForAccount key={selectedAccountId ?? ''} accountId={selectedAccountId} />
}
function StoreEmailInboxForAccount({ accountId }: { accountId: string | null }) {
  const role = useStaffRole()
  const router = useRouter()
  const params = useSearchParams()
  const [connection, setConnection] = useState<AccountEmailConnection | null>(null)
  const [connectionError, setConnectionError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!accountId) return
    let live = true
    setConnectionError('')
    void withRequestTimeout(api.accountEmail.connection(accountId)).then(result => {
      if (!live) return
      if (!result.success || !result.data) throw new Error('Connection failed')
      setConnection(result.data)
    }).catch(() => { if (live) setConnectionError('メールの接続状態を読み込めませんでした。') })
    return () => { live = false }
  }, [accountId, attempt])
  const enabled = !connectionError && Boolean(connection?.connectionId) && (connection?.status === 'connected' || connection?.status === 'pending' && Boolean(connection.checkedAt))
  const inbox = useStoreEmailInbox(accountId, '', enabled, connection?.connectionId ?? null)
  const [selected, setSelected] = useState<AccountEmailInboxItem | null>(null)
  const selectedKey = selected ? storeEmailKey(selected) : null
  const urlThread = params.get('source') === 'store' ? params.get('thread') : null
  const item = enabled ? inbox.rows.find(row => selectedKey ? storeEmailKey(row) === selectedKey : row.threadId === urlThread) ?? (selected?.connectionId === connection?.connectionId ? selected : null) : null
  const { narrowDesktop, wideInfoPanel, panesRef } = useInboxPanel()
  const back = () => { setSelected(null); const query = new URLSearchParams(params.toString()); query.delete('thread'); query.delete('source'); router.replace(`/chats?${query}`) }
  const select = (row: AccountEmailInboxItem) => {
    setSelected(row)
    const query = new URLSearchParams(params.toString()); query.set('channel', 'email'); query.set('source', 'store'); query.set('thread', row.threadId)
    query.delete('friend'); query.delete('friendId'); query.delete('igSender'); query.delete('igAccount')
    router.replace(`/chats?${query}`)
  }
  return <InboxPage boardId="eovoG" composed elementRef={panesRef} narrowMode={narrowDesktop ? item ? 'detail' : 'list' : undefined} narrowBack={<Button onClick={back}>‹ 一覧を表示</Button>}>
    <InboxListPane selected={Boolean(item)}>
      <InboxListHeader><InboxListHeadline><PageTitle>受信箱</PageTitle></InboxListHeadline><InboxChannelTabs /></InboxListHeader>
      <InboxChannelRows>
        {connectionError ? <Notice tone="danger" message={connectionError} action={<Button variant="text" size="inline" onClick={() => setAttempt(value => value + 1)}>もう一度読み込む</Button>} /> : !connection ? <ListState kind="loading" /> : null}
        {inbox.error ? <Notice tone="danger" message={inbox.error} action={<Button variant="text" size="inline" busyLabel="読み込んでいます…" widthReserve="idle" onClick={() => inbox.reload()}>もう一度読み込む</Button>} /> : null}
        {inbox.loading ? <ListState kind="loading" /> : null}
        {enabled && !inbox.loading && !inbox.error && inbox.rows.length === 0 ? <ListState kind="empty" title="まだ会話がありません" description="店のメールに問い合わせが届くと、ここに出ます。" /> : null}
        {connection && !enabled && !connectionError && !wideInfoPanel ? <InboxChannelSetupGuide channel="email" staffRole={role} onOpenSettings={href => router.push(href)} /> : null}
      {inbox.rows.map(row => <InboxChannelRow key={storeEmailKey(row)} name={row.customerName} preview={row.subject || row.preview} at={row.lastMessageAt || row.lastIncomingAt} unread={row.isUnread} badge={<InboxChannelBadge channel="email" />} selected={Boolean(item && storeEmailKey(row) === storeEmailKey(item))} onClick={() => select(row)} />)}
        {inbox.hasMore ? <InboxHistoryButton context="list" busy={inbox.busy} onClick={() => void inbox.more()}>メールの続きを読み込む</InboxHistoryButton> : null}
      </InboxChannelRows>
    </InboxListPane>
    {item ? <StoreEmailThread key={storeEmailKey(item)} item={item} onRead={() => void inbox.reload()} onBack={back} /> : <InboxConversationPane selected={false}>
      {connection && !enabled && wideInfoPanel ? <InboxChannelSetupGuide channel="email" staffRole={role} onOpenSettings={href => router.push(href)} /> : connection && !enabled ? null : <ListState kind="empty" title="会話を選んでください" description="店のメールの内容をここで読めます。" />}
    </InboxConversationPane>}
  </InboxPage>
}
