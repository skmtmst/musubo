import type { ChatListItem } from '@/lib/api'
import { accountEmailChatTarget } from './account-email-chat-target'
import { instagramChatTarget } from './instagram-chat-target'
import { isLineChat } from './inbox-channel-identity'

/** 一覧にも本文と同じ店・接続世代の境界を適用する。IDの形から経路を推測しない。 */
export function acceptsInboxChat(row: ChatListItem, accountId: string | null, channel: 'all' | 'line' | 'instagram' | 'email', emailEnabled: boolean, connectionId?: string | null): boolean {
  if (row.lineAccountId && accountId && row.lineAccountId !== accountId) return false
  if (channel !== 'all' && (row.channel ?? 'line') !== channel) return false
  if (row.channel === 'instagram') return Boolean(accountId && instagramChatTarget(row)?.lineAccountId === accountId)
  if (row.channel === 'email') return Boolean(accountId && emailEnabled && connectionId && accountEmailChatTarget(row)?.accountId === accountId && row.connectionId === connectionId)
  return isLineChat(row)
}
