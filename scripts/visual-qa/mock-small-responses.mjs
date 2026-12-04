export const VISUAL_QA_PASSKEYS = [
  { id: 'pk-1', createdAt: '2026-08-20T01:02:03.000Z', lastUsedAt: '2026-09-30T10:02:00.000Z' },
  { id: 'pk-2', createdAt: '2026-09-01T04:05:06.000Z', lastUsedAt: null },
]

export function conversionReportForPeriod(query, report) {
  const from = query.get('from') ?? ''
  const to = query.get('to') ?? ''
  return {
    success: true,
    data: {
      ...report,
      range: { from: `${from} 00:00:00`, to: `${to} 23:59:59`, timeZone: 'Asia/Tokyo' },
      daily: report.daily.filter((item) => item.day >= from && item.day <= to),
    },
  }
}

/** 共有メール・メール会話スレッドの画面確認用応答。 */
export function hqMailAndSupportThreadResponse(pathname, query, supportEmailItems, operators) {
  if (pathname === '/api/hq/mail') {
    const status = query.get('status') || 'all'
    const q = (query.get('q') || '').trim().toLowerCase()
    const items = supportEmailItems.filter((item) => {
      if (status !== 'all' && item.status !== status) return false
      if (!q) return true
      return [item.customerName, item.customerIdentifier, item.subject, item.preview]
        .some((field) => String(field || '').toLowerCase().includes(q))
    })
    return {
      success: true,
      data: {
        items,
        summary: {
          total: items.length,
          line: 0,
          email: items.length,
          emailUnread: items.filter((item) => item.isUnread).length,
          oldestWaitMinutes: null,
        },
      },
    }
  }
  if (pathname === '/api/hq/mail/counts') {
    const status = query.get('status') || 'all'
    const q = (query.get('q') || '').trim().toLowerCase()
    const base = supportEmailItems.filter((item) => {
      if (!q) return true
      return [item.customerName, item.customerIdentifier, item.subject, item.preview]
        .some((field) => String(field || '').toLowerCase().includes(q))
    })
    const scoped = status === 'all' ? base : base.filter((item) => item.status === status)
    const unreadInScoped = scoped.filter((item) => item.status === 'unread').length
    return {
      success: true,
      data: {
        all: scoped.length,
        reply: unreadInScoped,
        overdue: unreadInScoped,
        byStatus: {
          unread: base.filter((item) => item.status === 'unread').length,
          in_progress: base.filter((item) => item.status === 'in_progress').length,
          on_hold: base.filter((item) => item.status === 'on_hold').length,
          resolved: base.filter((item) => item.status === 'resolved').length,
        },
      },
    }
  }
  if (pathname === '/api/hq/mail/operators') {
    return { success: true, data: operators }
  }
  if (/^\/api\/hq\/mail\/threads\/[^/]+\/events$/.test(pathname)) {
    return { success: true, data: [] }
  }
  const emailThread = /^\/api\/(?:support\/email|hq\/mail)\/threads\/([^/]+)$/.exec(pathname)
  if (!emailThread) return null
  const item = supportEmailItems.find((mail) => mail.threadId === emailThread[1])
  if (!item) return { success: false, error: 'Thread not found' }
  const thread = {
    id: item.threadId,
    customer_email: item.customerIdentifier,
    customer_name: item.customerName,
    subject: item.subject,
    status: item.status,
    assigned_staff_id: item.assignedStaffId,
    notes: null,
    last_message_at: item.lastIncomingAt,
    last_incoming_at: item.lastIncomingAt,
    last_outgoing_at: null,
    resolved_at: null,
    revision: item.revision,
  }
  const messages = [
    {
      id: `${item.threadId}-msg-1`,
      direction: 'incoming',
      sender_email: item.customerIdentifier,
      sender_name: item.customerName,
      recipient_email: 'support@example.com',
      subject: item.subject,
      body_text: item.preview,
      sent_by_staff_id: null,
      sent_by_staff_name: null,
      created_at: item.lastIncomingAt,
    },
    {
      id: `${item.threadId}-msg-2`,
      direction: 'outgoing',
      sender_email: 'support@example.com',
      sender_name: null,
      recipient_email: item.customerIdentifier,
      subject: `Re: ${item.subject}`,
      body_text: 'ご連絡ありがとうございます。確認してご案内します。',
      sent_by_staff_id: 'operator-kenta',
      sent_by_staff_name: 'Kenta',
      created_at: item.lastIncomingAt,
    },
  ]
  return {
    success: true,
    data: {
      thread,
      messages,
      total: messages.length,
      hasMoreOlder: false,
      oldestCursor: null,
      newestCursor: null,
    },
  }
}
