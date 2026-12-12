import type { ChatListItem } from '@/lib/api'
/** 受信箱一覧の続きを読む位置。口の並び（未読が先・新しい順）と同じ3点。 */
export type ListCursor = { at: string; id: string; unread: 0 | 1 }

/** LINEの既読管理キーは互換を保ち、他の経路は明示された組で分離する。 */
export function inboxChatKey(row: Pick<ChatListItem, 'id'> & Partial<Pick<ChatListItem, 'channel' | 'lineAccountId' | 'friendId' | 'instagramId' | 'threadId' | 'connectionId'>>): string {
  if (row.channel === 'instagram') return JSON.stringify(['instagram', row.lineAccountId, row.instagramId, row.friendId])
  if (row.channel === 'email') return JSON.stringify(['email', row.lineAccountId, row.connectionId, row.threadId])
  return row.id
}
/** 共通カーソルがあるAPIはその値を優先。旧APIだけ末尾の行から作る。 */
export function inboxPageCursor(response: unknown): ListCursor | null | undefined {
  if (!response || typeof response !== 'object' || !('nextCursor' in response)) return undefined
  const cursor = response.nextCursor
  if (cursor === null) return null
  if (cursor && typeof cursor === 'object' && 'beforeAt' in cursor && 'beforeId' in cursor && 'beforeUnread' in cursor
    && typeof cursor.beforeAt === 'string' && typeof cursor.beforeId === 'string' && (cursor.beforeUnread === 0 || cursor.beforeUnread === 1)) {
    return { at: cursor.beforeAt, id: cursor.beforeId, unread: cursor.beforeUnread }
  }
  throw new Error('Invalid inbox cursor')
}

export function isLineChat(row: { channel?: ChatListItem['channel'] }): boolean { return !row.channel || row.channel === 'line' }
