import { accountEmailInboxMock } from './account-email-inbox-mock.mjs'
import { instagramInboxMock } from './instagram-inbox-mock.mjs'

/** 受信箱の撮影用応答をHTTPへ渡す。対象外は既存の経路へ進む。 */
export function writeInboxMockResponse(res, result) {
  if (!result) return false
  res.setHeader('Content-Type', 'application/json')
  res.writeHead(result.status).end(JSON.stringify(result.body))
  return true
}

/** 既存の媒体別応答を共通の書き出しに渡す。 */
export function respondToInboxOrPreflight(method, url, res) {
  if (method === 'OPTIONS') {
    res.writeHead(204).end()
    return true
  }
  return writeInboxMockResponse(res, accountEmailInboxMock(method, url.pathname, url.searchParams))
    || writeInboxMockResponse(res, instagramInboxMock(method, url.pathname, url.searchParams))
}

/** C12（担当割り当て・不在設定・返事の速さ）の撮影用読み取り見本。 */
export function inboxC12Read(pathname, query = new URLSearchParams()) {
  if (pathname === '/api/me/presence') return { success: true, data: { away: false } }
  if (pathname === '/api/inbox/routing-settings') {
    return {
      success: true,
      data: { strategy: 'none', targets: [], enabled: true, firstResponseMinutes: 30, businessHoursOnly: true, version: 3, escalateTeamId: null, unassignedCount: 4 },
    }
  }
  if (/^\/api\/inbox\/routing\/apply-unassigned\/[^/]+$/.test(pathname)) {
    return { success: true, data: { id: pathname.split('/').pop(), status: 'succeeded', assigned: 3, skipped: 1, total: 4 } }
  }
  if (pathname === '/api/analytics/inbox-response') {
    const from = query.get('from') ?? '2026-09-02'
    const to = query.get('to') ?? '2026-10-01'
    if (query.get('account_id') === 'visual-qa-empty') {
      return { success: true, data: { period: { from, to, days: 30 }, byStaff: [], weekly: [], automatic: { count: 0 } } }
    }
    return {
      success: true,
      data: {
        period: { from, to, days: 30 },
        byStaff: [
          { staffId: 'stf-1', name: '見本 110', count: 28, conversationCount: 22, medianFirstResponseMinutes: 8.5, withinSlaRate: 92.9 },
          { staffId: 'stf-3', name: '見本 30', count: 19, conversationCount: 16, medianFirstResponseMinutes: 14, withinSlaRate: 84.2 },
          { staffId: null, name: '担当不明', count: 3, conversationCount: 3, medianFirstResponseMinutes: 21, withinSlaRate: 66.7 },
        ],
        weekly: [
          { week: '2026-09-07', count: 11, medianFirstResponseMinutes: 13.5 },
          { week: '2026-09-14', count: 14, medianFirstResponseMinutes: 11 },
          { week: '2026-09-21', count: 13, medianFirstResponseMinutes: 9.5 },
          { week: '2026-09-28', count: 12, medianFirstResponseMinutes: 8.5 },
        ],
        automatic: { count: 46 },
      },
    }
  }
  if (pathname === '/api/analytics/inbox-response/conversations') {
    return {
      success: true,
      data: {
        items: [
          { chatId: 'chat-1', friendId: 'friend-1', name: '見本 143', respondedAt: '2026-10-01T02:15:00.000Z' },
          { chatId: 'chat-2', friendId: 'friend-2', name: '見本 109', respondedAt: '2026-09-30T06:40:00.000Z' },
          { chatId: 'chat-3', friendId: 'friend-3', name: '見本 88', respondedAt: '2026-09-29T01:10:00.000Z' },
        ],
        nextOffset: null,
      },
    }
  }
  return null
}

/** C12（担当割り当て・不在設定）の撮影用書き込み見本（保存はしない）。 */
export function inboxC12Write(method, pathname) {
  if (method === 'PUT' && pathname === '/api/me/presence') return { away: false }
  if (method === 'PUT' && pathname === '/api/inbox/routing-settings') {
    return { strategy: 'none', targets: [], enabled: true, firstResponseMinutes: 30, businessHoursOnly: true, version: 4, escalateTeamId: null, unassignedCount: 4 }
  }
  if (method === 'POST' && pathname === '/api/inbox/routing/apply-unassigned') {
    return { id: 'job-visual-qa-1', status: 'succeeded', assigned: 3, skipped: 1, total: 4 }
  }
  return null
}
