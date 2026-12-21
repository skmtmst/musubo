'use client'
import { useEffect, useRef, useState } from 'react'
import type { InstagramInboxConversation } from '@line-crm/shared'
import { useRouter, useSearchParams } from 'next/navigation'
import { useAccount } from '@/contexts/account-context'
import { useStaffRole } from '@/lib/staff-role'
import Button from '@/components/shared/button'
import Notice from '@/components/shared/notice'
import ListState from '@/components/shared/list-state'
import InboxChannelBadge from '@/components/shared/inbox-channel-badge'
import SearchField from '@/components/shared/search-field'
import { InboxChannelRow, InboxChannelRows, InboxListHeader, InboxListHeadline, InboxHistoryButton, InboxListSearch } from '@/components/shared/inbox-list'
import { SEARCH_QUERY_MAX_LENGTH, clampSearchQuery } from '@/lib/search-query'
import { InboxPage, InboxListPane, InboxConversationPane } from '@/components/templates/inbox-page'
import { PageTitle } from '@/components/templates/page-frame'
import { InstagramInboxPermissionNotice, InboxChannelTabs, useInboxChannelTabs } from './inbox-channel-tabs'
import { InboxChannelSetupGuide } from './inbox-empty-guide'
import { ConnectedInstagramConversation } from './instagram-conversation'
import { useInboxPanel } from './use-inbox-panel'
import { instagramConversationKey, useInstagramInbox } from './use-instagram-inbox'

/** 既存の受信経路タブから開くIG受信箱。I3の混在一覧とは別に専用APIを使用する。 */
export default function InstagramInbox() {
  const { selectedAccountId, loading: accountLoading } = useAccount()
  const params = useSearchParams()
  const router = useRouter()
  const previousAccount = useRef(selectedAccountId)
  useEffect(() => {
    if (previousAccount.current === null) { previousAccount.current = selectedAccountId; return }
    if (previousAccount.current === selectedAccountId) return
    previousAccount.current = selectedAccountId
    const query = new URLSearchParams(params.toString()); query.delete('igSender'); query.delete('igAccount')
    router.replace(`/chats?${query}`)
  }, [selectedAccountId, params, router])
  // 外側のkeyで店変更時の送信中・入力・選択をすべて切り離す。
  return <InstagramInboxForAccount key={selectedAccountId ?? ''} accountId={accountLoading ? null : selectedAccountId} />
}
function InstagramInboxForAccount({ accountId }: { accountId: string | null }) {
  const tabs = useInboxChannelTabs()
  const role = useStaffRole()
  const router = useRouter()
  const params = useSearchParams()
  const [searchQuery, setSearchQuery] = useState(() => clampSearchQuery(params.get('q') ?? ''))
  const [debouncedQuery, setDebouncedQuery] = useState(() => clampSearchQuery((params.get('q') ?? '').trim()))
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(clampSearchQuery(searchQuery.trim())), 250)
    return () => window.clearTimeout(timer)
  }, [searchQuery])
  const inbox = useInstagramInbox(
    accountId,
    Boolean(accountId) && ['connected', 'disconnected', 'permission_required'].includes(tabs.connection),
    debouncedQuery,
  )
  const [selected, setSelected] = useState<InstagramInboxConversation | null>(null)
  const selectedKey = (selected ? instagramConversationKey(selected) : null) ?? (params.get('igSender') && params.get('igAccount') && accountId
    ? JSON.stringify([accountId, params.get('igAccount'), params.get('igSender')]) : null)
  const chat = inbox.rows.find(row => instagramConversationKey(row) === selectedKey) ?? selected
  const { narrowDesktop, wideInfoPanel, panesRef } = useInboxPanel()
  const back = () => { setSelected(null); const query = new URLSearchParams(params.toString()); query.delete('igSender'); query.delete('igAccount'); router.replace(`/chats?${query}`) }
  const select = (row: InstagramInboxConversation) => {
    setSelected(row); const query = new URLSearchParams(params.toString()); query.set('igSender', row.friendId); query.set('igAccount', row.instagramId); query.delete('friend'); query.delete('friendId'); query.delete('thread'); query.delete('source'); router.replace(`/chats?${query}`)
  }
  return <InboxPage boardId="eovoG" notice={tabs.requestedInstagram && tabs.connection === 'permission_required' ? <InstagramInboxPermissionNotice state={tabs} /> : undefined} composed elementRef={panesRef} narrowMode={narrowDesktop ? chat ? 'detail' : 'list' : undefined} narrowBack={<Button onClick={back}>‹ 一覧を表示</Button>}>
    <InboxListPane selected={Boolean(chat)}>
      <InboxListHeader><InboxListHeadline><PageTitle>受信箱</PageTitle></InboxListHeadline><InboxChannelTabs state={tabs} /></InboxListHeader>
      <InboxListSearch>
        <SearchField
          value={searchQuery}
          onChange={value => setSearchQuery(clampSearchQuery(value))}
          onClear={() => { setSearchQuery(''); setDebouncedQuery('') }}
          maxLength={SEARCH_QUERY_MAX_LENGTH}
          placeholder="名前・メールアドレス・内容で探す"
          aria-label="名前・メールアドレス・内容で検索"
        />
      </InboxListSearch>
      <InboxChannelRows>
      {!accountId ? <ListState kind="empty" title="LINE公式アカウントを選んでください" description="Instagram の会話は店ごとに確認できます。" /> : null}
      {inbox.error ? <Notice tone="danger" message={inbox.error} action={<Button variant="text" size="inline" busyLabel="読み込んでいます…" widthReserve="idle" onClick={() => inbox.reload()}>もう一度読み込む</Button>} /> : null}
      {inbox.loading ? <ListState kind="loading" /> : null}
      {!inbox.loading && !inbox.error && accountId && inbox.rows.length === 0 && tabs.unconfiguredChannel !== 'instagram' && tabs.connection !== 'loading' && tabs.connection !== 'error' ? <ListState kind="empty" title={debouncedQuery ? '条件に合う会話がありません' : 'まだ会話がありません'} description={debouncedQuery ? '検索語を変えてもう一度お試しください。' : 'Instagram の DM が届くとここに出ます。'} /> : null}
      {tabs.unconfiguredChannel === 'instagram' && !wideInfoPanel && !inbox.loading && !inbox.error && inbox.rows.length === 0 ? <InboxChannelSetupGuide channel="instagram" staffRole={role} onOpenSettings={href => router.push(href)} /> : null}
      {inbox.rows.map(row => <InboxChannelRow key={instagramConversationKey(row)} name={row.friendName} pictureUrl={row.friendPictureUrl} preview={row.lastMessageContent} at={row.lastMessageAt} unread={row.isUnread} badge={<InboxChannelBadge channel="instagram" />} selected={instagramConversationKey(row) === selectedKey} onClick={() => select(row)} />)}
      {inbox.hasMore ? <InboxHistoryButton context="list" busy={inbox.busy} onClick={() => void inbox.more()}>さらに読み込む</InboxHistoryButton> : null}
      </InboxChannelRows>
    </InboxListPane>
    {chat ? <ConnectedInstagramConversation key={instagramConversationKey(chat)} chat={chat} onChanged={() => void inbox.reload()} onBack={back} /> : <InboxConversationPane selected={false}>
      {tabs.unconfiguredChannel === 'instagram' && wideInfoPanel ? <InboxChannelSetupGuide channel="instagram" staffRole={role} onOpenSettings={href => router.push(href)} /> : tabs.unconfiguredChannel === 'instagram' ? null : <ListState kind="empty" title="会話を選んでください" description="左の一覧で Instagram の会話を選ぶと、ここで読んで返信できます。" />}
    </InboxConversationPane>}
  </InboxPage>
}
