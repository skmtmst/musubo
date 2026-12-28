import type { AccountEmailConnection, AccountEmailInboxList, AccountEmailThreadDetail } from './account-email.js';

/** 撮影用の架空データ。URLの店に合わせて生成し、本物の本文やアドレスを使わない。 */
export function accountEmailFixtures(accountId = 'sample-store') {
  const connectionId = `sample-connection-${accountId}`;
  const threadId = `sample-thread-${accountId}`;
  const at = '2026-12-12T03:00:00.000Z';
  const connected: AccountEmailConnection = {
    status: 'connected', connectionId, address: 'inbox-sample@inbox.example.org',
    mailbox: 'shop@example.org', canReply: false, forwardingConfirmation: null,
    issue: null, checkedAt: at,
  };
  const connection = (status: AccountEmailConnection['status'], issue: AccountEmailConnection['issue'] = null): AccountEmailConnection => ({
    ...connected, status, issue, checkedAt: status === 'connected' ? at : null,
    ...(status === 'disconnected' || status === 'revoked' ? { connectionId: null, address: null, mailbox: null } : {}),
  });
  const attachment = { id: `sample-file-${accountId}`, filename: 'お問い合わせ.pdf', contentType: 'application/pdf', size: 1024, access: 'view' as const, kept: false };
  const inbox: AccountEmailInboxList = {
    items: [{ id: `email:${threadId}`, threadId, channel: 'email', accountId, connectionId, canReply: false,
      customerName: '見本のお客さま', customerIdentifier: 'customer@example.org', subject: '商品の確認',
      preview: '商品の使い方について教えてください。', status: 'unread', revision: 1,
      assignedStaffId: null, assignedStaffName: null, lastMessageAt: at, lastIncomingAt: at, isUnread: true }],
    summary: { total: 1, email: 1, emailUnread: 1 },
    sort: [{ field: 'isUnread', direction: 'desc' }, { field: 'lastMessageAt', direction: 'desc' }, { field: 'threadId', direction: 'desc' }],
  };
  const thread: AccountEmailThreadDetail = {
    accountId, connectionId, channel: 'email', canReply: false,
    thread: { id: threadId, subject: '商品の確認', customer_name: '見本のお客さま', customer_email: 'customer@example.org',
      status: 'unread', assigned_staff_id: null, notes: null, revision: 1 },
    messages: [{ id: `sample-message-${accountId}`, direction: 'incoming', sender_email: 'customer@example.org',
      sender_name: '見本のお客さま', subject: '商品の確認', body_text: '商品の使い方について教えてください。',
      created_at: at, sent_by_staff_name: null, attachments: [attachment] }],
    hasMoreOlder: false, oldestCursor: `${at}~sample-message-${accountId}`, newestCursor: `${at}~sample-message-${accountId}`,
  };
  return {
    connected, disconnected: connection('disconnected'), setup: connection('setup'), pending: connection('pending'),
    delayed: connection('pending', 'confirmation_delayed'), expired: connection('pending', 'verification_expired'),
    automated: connection('connected', 'automated_mail'), revoked: connection('revoked'),
    staff: { ...connected, address: null, mailbox: null, forwardingConfirmation: null },
    inbox, latestInbox: { ...inbox, sort: [{ field: 'lastMessageAt', direction: 'desc' }, { field: 'threadId', direction: 'desc' }] } satisfies AccountEmailInboxList, empty: { items: [], summary: { total: 0, email: 0, emailUnread: 0 } } satisfies AccountEmailInboxList,
    thread, error: { success: false, error: 'メールを取得できませんでした' },
  };
}
