/** 受信箱IGの撮影用。VISUAL_QA_INSTAGRAM_INBOX=ready|unknown|expired|permission_required|disconnected|error。
 * 外部通信・保存はしない。not_sentの要求でも再送を許可しない。
 */
export function instagramInboxMock(method, pathname, query, mode = process.env.VISUAL_QA_INSTAGRAM_INBOX) {
  if (!mode || method === 'OPTIONS' || !(/^\/api\/instagram\/(?:inbox|inbox-status|conversations\/|messages\/)/.test(pathname))) return null
  const result = (data, status = 200) => ({ status, body: { success: status < 400, ...(status < 400 ? { data } : { error: data }) } })
  const state = ['disconnected', 'permission_required'].includes(mode) ? mode : 'ready'
  if (mode === 'error') return result('Instagramの情報を取得できません', 503)
  if (method === 'GET' && pathname === '/api/instagram/inbox-status') return result({ state })
  const account = query.get('lineAccountId') || 'acc-1'
  const business = query.get('instagramId') || '170000000000001'
  if (method === 'GET' && pathname === '/api/instagram/inbox') return result({
    conversations: [{ id: 'fixture-instagram-conversation', channel: 'instagram', lineAccountId: account,
      instagramId: business, instagramUsername: 'example_shop', friendId: 'ig-customer-1', friendName: 'Instagramユーザー',
      lastMessageContent: '営業時間を教えてください', lastMessageAt: '2026-12-12T03:00:00.000Z',
      lastMessageDirection: 'incoming', isUnread: true }], total: 1, nextCursor: null,
  })
  if (method === 'GET' && /^\/api\/instagram\/conversations\/[^/]+$/.test(pathname)) return result({
    messages: [{ id: 'ig-incoming-example', content: '営業時間を教えてください', direction: 'incoming',
      createdAt: mode === 'expired' ? '2026-12-10T03:00:00.000Z' : '2026-12-12T03:00:00.000Z' }],
    replyState: state,
    pendingReply: mode === 'unknown' ? { key: 'fixture-reply-unknown', content: '本日は18時まで営業しています。',
      canResolve: true, canResolveNotSent: false, resolveAt: null, serverNow: '2026-12-12T03:10:00.000Z', warning: null } : null,
    lateEchoNotice: null, reconciliationWarning: null,
  })
  if (method === 'POST' && pathname.endsWith('/read')) return result({})
  if (method === 'POST' && pathname.endsWith('/resolve')) return result('届いたか確かめられないため再送できません。', 409)
  if (method === 'POST' && pathname.endsWith('/reply')) {
    if (mode === 'unknown') return result('送信結果を確認できません。Instagramで確認してください', 502)
    if (mode !== 'ready') return result('接続・権限・返信期限を確認してください', 409)
    return result({ messageId: 'ig-outgoing-example', replayed: false })
  }
  return null
}
