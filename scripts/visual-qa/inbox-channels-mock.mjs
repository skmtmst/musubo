import { accountEmailFixtures } from '../../packages/shared/dist/account-email-fixtures.js'

export function oldestUnansweredMock(pathname, query, chats) {
  if (pathname !== '/api/chats/oldest-unanswered') return null
  const status = query.get('status')
  if (status && status !== 'all' && status !== 'unread') return { success: true, data: null }
  const unreadRows = chats
    .filter((chat) => chat.status === 'unread' && chat.lastMessageAt)
    .sort((a, b) => Date.parse(a.lastMessageAt) - Date.parse(b.lastMessageAt) || String(a.id).localeCompare(String(b.id)))
  return { success: true, data: unreadRows[0] ? { ...unreadRows[0], channel: 'line' } : null }
}

/** VISUAL_QA_INBOX_CHANNELS=1で3経路の一覧・件数を撮影する。外部通信や保存はしない。 */
export function inboxChannelsMock(method, pathname, query, enabled = process.env.VISUAL_QA_INBOX_CHANNELS === '1') {
  if (!enabled || method !== 'GET' || !['/api/chats', '/api/chats/quick-counts', '/api/chats/oldest-unanswered'].includes(pathname)) return null
  const channel = query.get('channel') || (pathname.endsWith('/quick-counts') || pathname.endsWith('/oldest-unanswered') ? 'all' : 'line')
  const account = query.get('lineAccountId') || query.get('accountId') || 'acc-1'
  const email = accountEmailFixtures(account).inbox.items[0]
  const common = { lineAccountId: account, friendPictureUrl: null, operatorId: null, operatorName: null, isAttention: false,
    status: 'unread', revision: 0, notes: null, lastMessageDirection: 'incoming', lastMessageType: 'text', isUnread: true,
    createdAt: '2026-12-12T00:00:00.000Z', updatedAt: '2026-12-12T03:00:00.000Z' }
  const rows = [
    { ...common, id: 'fixture-line', channel: 'line', friendId: 'fixture-line', friendName: '見本のお客さま', lastMessageAt: '2026-12-12T03:00:00.000Z', lastMessageContent: '予約を相談したいです' },
    { ...common, id: 'fixture-instagram', channel: 'instagram', friendId: 'ig-customer-1', instagramId: '170000000000001', instagramUsername: 'example_shop', friendName: 'Instagramユーザー', lastMessageAt: '2026-12-12T02:59:00.000Z', lastMessageContent: '営業時間を教えてください' },
    { ...common, id: 'fixture-email', channel: 'email', emailSource: 'account', threadId: email.threadId, connectionId: email.connectionId, canReply: false, friendId: '', friendName: 'メールのお客さま', lastMessageAt: '2026-12-12T02:58:00.000Z', lastMessageContent: '持ち物について教えてください' },
  ].filter(row => channel === 'all' || row.channel === channel)
  if (pathname.endsWith('/oldest-unanswered')) {
    const oldest = [...rows].sort((a, b) => Date.parse(a.lastMessageAt) - Date.parse(b.lastMessageAt))[0] ?? null
    return { success: true, data: oldest }
  }
  if (pathname.endsWith('/quick-counts')) {
    const counts = channel => ({ all: rows.filter(row => row.channel === channel).length, reply: rows.filter(row => row.channel === channel).length, overdue: 0 })
    return { success: true, data: { all: rows.length, reply: rows.length, overdue: 0, line: counts('line'), instagram: counts('instagram'), email: counts('email') } }
  }
  return { success: true, data: rows, items: rows, limit: 50, nextCursor: null, sort: [{field:'lastMessageAt',direction:'desc'},{field:'id',direction:'desc'}] }
}
