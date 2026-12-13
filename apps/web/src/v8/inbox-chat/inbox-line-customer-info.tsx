'use client'
import FriendInfoSidebarBoundary from '@/components/chats/friend-info-sidebar-boundary'
import FriendInfoSidebar from '@/components/chats/friend-info-sidebar'
import type { ChatDetail } from './inbox-model'

/** LINEの既存顧客欄をそのまま使う。タグの取得・候補・保存の守りを作り直さない。 */
export default function InboxLineCustomerInfo({ accountId, friendId, selectedChatId, chatDetail, operators, onChatChanged }: {
  accountId: string | null; friendId: string | null; selectedChatId: string | null; chatDetail: ChatDetail | null
  operators: { id: string; name: string }[]; onChatChanged: () => void
}) {
  const current = chatDetail?.id === selectedChatId ? chatDetail : null
  return <FriendInfoSidebarBoundary resetKey={`${accountId ?? ''}:${friendId ?? ''}`}><FriendInfoSidebar
    lastContactAt={current?.lastMessageAt ?? null}
    friendId={friendId} accountId={accountId ?? undefined}
    chatId={current?.id ?? null} revision={current?.revision}
    operators={operators} operatorId={current?.operatorId ?? null} onChatChanged={onChatChanged}
    operatorName={chatDetail?.operatorId ? operators.find(operator => operator.id === chatDetail.operatorId)?.name ?? chatDetail.operatorName ?? '担当者不明' : null}
    chatStatus={current ? { status: current.status, notes: current.notes } : undefined}
  /></FriendInfoSidebarBoundary>
}
