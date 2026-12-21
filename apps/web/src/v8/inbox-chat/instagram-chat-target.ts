import type { InstagramInboxConversation } from '@line-crm/shared'
import type { ChatListItem } from '@/lib/api'

/** 一覧の明示した経路・店・Instagram・相手を使う。ID文字列の見た目では判定しない。 */
export function instagramChatTarget(chat: ChatListItem): InstagramInboxConversation | null {
  if (chat.channel !== 'instagram' || !chat.lineAccountId || !chat.instagramId || !chat.friendId) return null
  return {
    id: chat.id, channel: 'instagram', lineAccountId: chat.lineAccountId,
    instagramId: chat.instagramId, instagramUsername: chat.instagramUsername ?? null,
    friendId: chat.friendId, friendName: chat.friendName, friendPictureUrl: chat.friendPictureUrl ?? null,
    lastMessageContent: chat.lastMessageContent ?? '', lastMessageAt: chat.lastMessageAt ?? '',
    lastMessageDirection: chat.lastMessageDirection ?? 'incoming', isUnread: chat.isUnread,
  }
}
