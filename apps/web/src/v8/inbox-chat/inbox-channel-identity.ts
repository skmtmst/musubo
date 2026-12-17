import type { ChatListItem } from '@/lib/api'
export type ListCursor = { at: string; id: string; unread?: 0 | 1 }

/** LINEの既読管理キーは互換を保ち、他の経路は明示された組で分離する。 */
export function inboxChatKey(row: Pick<ChatListItem, 'id'> & Partial<Pick<ChatListItem, 'channel' | 'lineAccountId' | 'friendId' | 'instagramId' | 'threadId' | 'connectionId'>>): string {
  if (row.channel === 'instagram') return JSON.stringify(['instagram', row.lineAccountId, row.instagramId, row.friendId])
  if (row.channel === 'email') return JSON.stringify(['email', row.lineAccountId, row.connectionId, row.threadId])
  return row.id
}
/** 共通カーソルがあるAPIはその値を優先。旧APIだけ末尾の行から作る。 */
export function inboxPageCursor(response: unknown, unreadFirst = false): ListCursor | null | undefined {
  if (!response || typeof response !== 'object' || !('nextCursor' in response)) return undefined
  const cursor = response.nextCursor
  if (cursor === null) return null
  if (cursor && typeof cursor === 'object' && 'beforeAt' in cursor && 'beforeId' in cursor
    && typeof cursor.beforeAt === 'string' && typeof cursor.beforeId === 'string') {
    const unread = 'beforeUnread' in cursor ? cursor.beforeUnread : undefined
    // APIの未読カーソルは文字列。新しい順では未読の境界を使わない。
    if (unread === undefined && !unreadFirst) return { at: cursor.beforeAt, id: cursor.beforeId }
    if (unread === 0 || unread === 1 || unread === '0' || unread === '1') {
      return { at: cursor.beforeAt, id: cursor.beforeId, unread: unread === 1 || unread === '1' ? 1 : 0 }
    }
  }
  throw new Error('Invalid inbox cursor')
}

export function isLineChat(row: { channel?: ChatListItem['channel'] }): boolean { return !row.channel || row.channel === 'line' }
