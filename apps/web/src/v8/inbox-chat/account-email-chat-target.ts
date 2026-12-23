import type { AccountEmailInboxItem } from '@line-crm/shared'
import type { ChatListItem } from '@/lib/api'

/** 混在一覧の店メールを専用口へつなぐ。共有メールへは代替取得しない。 */
export function accountEmailChatTarget(row: ChatListItem): AccountEmailInboxItem | null {
  if (row.channel !== 'email' || row.emailSource !== 'account' || !row.lineAccountId || !row.connectionId || !row.threadId || row.canReply !== false) return null
  return {
    id: row.id, channel: 'email', accountId: row.lineAccountId, connectionId: row.connectionId,
    canReply: false, threadId: row.threadId, customerName: row.friendName,
    subject: row.lastMessageContent ?? '', preview: row.lastMessageContent ?? '',
    status: row.status, revision: row.revision, assignedStaffId: row.operatorId, assignedStaffName: row.operatorName,
    lastMessageAt: row.lastMessageAt, lastIncomingAt: row.lastMessageAt ?? '', isUnread: row.isUnread,
  }
}
