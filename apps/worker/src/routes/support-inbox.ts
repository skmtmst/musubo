import { parseInboxAccountQuery } from '../lib/inbox-account-query.js';
import { canReadHqSharedEmail, hasHqMailRole, HQ_MAIL_FORBIDDEN_ERROR } from '../lib/hq-mail-access.js';
import { parseOffsetPaging, buildOffsetListResponse, buildCursorListResponse, listQueryNumber } from '../lib/list-paging.js';
import { logger } from '@line-crm/shared/server';
import { lineMessagePreview } from '@line-crm/shared';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { Hono, type Context } from 'hono';
import PostalMime from 'postal-mime';
import type { Env } from '../worker-env.js';
import { denyReadOnly, requirePermission, requireRole } from '../middleware/role-guard.js';
import { computeUnansweredInbox, countUnanswered } from '../services/unanswered-inbox.js';
import { sendSupportEmailReply, storeSupportEmail } from '../services/support-email.js';
import { SUPPORT_EMAIL_RAW_MAX_CHARACTERS, verifySupportRelay } from '../services/support-relay.js';
import { isValidIdempotencyKey } from '../services/outbound-idempotency.js';
import { markInboxConversationRead } from '@line-crm/db';
import { getVisibleLineAccountScope } from '../services/account-access.js';
import { canAssignChatTo } from '../services/chat-assignees.js';
import {
  inboxEventStatement,
  inboxNoteStatement,
  isInboxStatus,
  acquireInboxReplyLease,
  releaseInboxReplyLease,
} from '../services/inbox-events.js';
import { fail } from '../lib/fail.js';
export const supportInbox = new Hono<Env>();

export function paginateSupportInboxItems<T>(items: T[], offset: number, limit: number): T[] {
  return items.slice(offset, offset + limit);
}

export function extractContactFormReceipt(text: string | undefined): {
  customerEmail?: string;
  customerName?: string;
  inquiry?: string;
} {
  if (!text) return {};
  const normalized = text.replace(/\r\n?/g, '\n');
  const email = normalized.match(/^メールアドレス[：:]\s*([^\s]+@[^\s]+)$/m)?.[1]?.trim();
  const rawName = normalized.match(/^お名前[：:]\s*(.+)$/m)?.[1]?.trim();
  const customerName = rawName
    ?.replace(/\s*\([^\n]*\)\s*様?\s*$/, '')
    .replace(/\s+様\s*$/, '')
    .trim();

  const label = normalized.match(/(?:^|\n)お問い合わせ内容[：:]\s*\n?/);
  let inquiry: string | undefined;
  if (label?.index != null) {
    inquiry = normalized.slice(label.index + label[0].length).trim();
    const footer = inquiry.search(
      /\n(?:━{4,}|本メールは自動配信|本メールにお心当たり|然-NEN-\s*$|https?:\/\/nen-petfood\.com\/contact)/m,
    );
    if (footer >= 0) inquiry = inquiry.slice(0, footer).trim();
  }
  return {
    customerEmail: email,
    customerName: customerName || undefined,
    inquiry: inquiry || undefined,
  };
}

supportInbox.post('/webhooks/xserver/support-email', inputJsonBoundary(), async (c) => {
  const secret = c.env.XSERVER_RELAY_SECRET;
  if (!secret) return c.json({ success: false, error: 'Relay not configured' }, 503);
  const rawBody = await c.req.text();
  const verified = await verifySupportRelay(
    secret,
    c.req.header('x-nen-timestamp'),
    c.req.header('x-nen-signature'),
    rawBody,
  );
  if (!verified) return c.json({ success: false, error: 'Invalid signature' }, 401);

  let payload: { raw?: string };
  try {
    payload = JSON.parse(rawBody) as { raw?: string };
  } catch {
    return inputError(c, { success: false, error: 'Invalid JSON' }, 400, []);
  }
  if (!payload.raw || payload.raw.length > SUPPORT_EMAIL_RAW_MAX_CHARACTERS) {
    return inputError(c, { success: false, error: 'Invalid email payload' }, 400, ["raw"]);
  }
  const binary = atob(payload.raw);
  const raw = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  const parsed = await PostalMime.parse(raw, {
    attachmentEncoding: 'arraybuffer', maxNestingDepth: 20, maxHeadersSize: 256 * 1024,
  });
  const replyAddress = Array.isArray(parsed.replyTo) ? parsed.replyTo[0] : parsed.replyTo;
  const recipients = Array.isArray(parsed.to) ? parsed.to : parsed.to ? [parsed.to] : [];
  const contactEmail = (c.env.CONTACT_EMAIL || 'contact-shed@nen-petfood.com').toLowerCase();
  const formCustomer = recipients.find(
    (recipient) => recipient.address && recipient.address.toLowerCase() !== contactEmail,
  );
  // EC-CUBE の控えは問い合わせ窓口へ BCC で届き、Reply-To が窓口でも To は実際の顧客になる。通常の受信と区別し、問い合わせの所有者は提出者へ結び付ける。
  const isContactFormReceipt = Boolean(formCustomer);
  const formData = isContactFormReceipt ? extractContactFormReceipt(parsed.text) : {};
  const sender = isContactFormReceipt
    ? formCustomer
    : replyAddress?.address
      ? replyAddress
      : parsed.from;
  if (!sender?.address) return inputError(c, { success: false, error: 'Missing sender' }, 400, ["raw"]);
  const result = await storeSupportEmail(c.env, {
    customerEmail: formData.customerEmail || sender.address,
    customerName: isContactFormReceipt
      ? formData.customerName || sender.name
      : parsed.from?.name,
    subject: parsed.subject,
    bodyText: formData.inquiry || parsed.text,
    bodyHtml: formData.inquiry ? undefined : parsed.html,
    sentAt: parsed.date || parsed.headers.find(h=>h.key==='received')?.value,
    messageId: parsed.messageId,
    inReplyTo: parsed.inReplyTo,
    references: parsed.references,
  });
  return c.json({ success: true, duplicate: result.duplicate });
});

type EmailThreadRow = {
  id: string;
  customer_email: string;
  customer_name: string | null;
  subject: string;
  status: 'unread' | 'in_progress' | 'on_hold' | 'resolved';
  revision: number;
  last_message_at: string;
  last_incoming_at: string;
  last_outgoing_at: string | null;
  preview: string | null;
  assigned_staff_id: string | null;
  assigned_staff_name: string | null;
  total_count: number;
  unread_count: number;
};

supportInbox.get('/api/support/summary', async (c) => {
  try {
    const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
    const canReadSharedEmail = canReadHqSharedEmail(c.get('staff'), scope);
    const [line, email] = await Promise.all([
      countUnanswered(c.env.DB, {
        allowedAccountIds: scope.allowedAccountIds,
        canSeeUnassigned: scope.canSeeUnassigned,
      }),
      !canReadSharedEmail ? Promise.resolve(null) : c.env.DB.prepare(
        `SELECT
           SUM(CASE WHEN status != 'resolved' THEN 1 ELSE 0 END) AS open_count,
           SUM(CASE WHEN status = 'unread' THEN 1 ELSE 0 END) AS unread_count,
           MIN(CASE WHEN status != 'resolved' THEN last_incoming_at END) AS oldest_at
         FROM support_email_threads`,
      ).first<{ open_count: number | null; unread_count: number | null; oldest_at: string | null }>(),
    ]);
    const emailOpen = email?.open_count ?? 0;
    const oldestCandidates = [
      line.oldestWaitMinutes == null ? null : line.oldestWaitMinutes,
      email?.oldest_at
        ? Math.max(0, Math.floor((Date.now() - new Date(email.oldest_at).getTime()) / 60_000))
        : null,
    ].filter((value): value is number => value != null);
    return c.json({
      success: true,
      data: {
        total: line.total + emailOpen,
        line: line.total,
        email: emailOpen,
        emailUnread: email?.unread_count ?? 0,
        oldestWaitMinutes: oldestCandidates.length ? Math.max(...oldestCandidates) : null,
      },
    });
  } catch (error) {
    throw error;
  }
});

export type SupportEmailListItem = {
  id: string;
  threadId: string;
  channel: 'email';
  customerName: string;
  customerIdentifier: string;
  subject: string;
  preview: string;
  status: 'unread' | 'in_progress' | 'on_hold' | 'resolved';
  revision: number;
  assignedStaffId: string | null;
  assignedStaffName: string | null;
  lastMessageAt: string;
  lastIncomingAt: string;
  lastOutgoingAt: string | null;
  isUnread: boolean;
};

export type SupportEmailQueryOptions = {
  staffId: string;
  status: string;
  query: string;
  assignee?: string;
  unreadOnly: boolean;
  quickFilter?: string;
  limit: number;
  offset?: number;
};

function buildEmailFilterClause(options: {
  status: string;
  query: string;
  assignee?: string;
  unreadOnly: boolean;
  quickFilter?: string;
}): { statusSql: string; searchSql: string; bindings: Array<string | number> } {
  const statusSql = options.status === 'all'
    ? '1=1'
    : options.status === 'resolved'
      ? `t.status = 'resolved'`
      : options.status === 'unread' || options.status === 'in_progress' || options.status === 'on_hold'
        ? 't.status = ?'
        : `t.status != 'resolved'`;
  const bindings: Array<string | number> = [];
  if (options.status === 'unread' || options.status === 'in_progress' || options.status === 'on_hold') {
    bindings.push(options.status);
  }
  let searchSql = '';
  if (options.query) {
    // LIKE ではなく instr。D1 の LIKE 50バイト制限で長い検索語が失敗するのを防ぐ。
    searchSql = `AND (
      instr(lower(t.customer_email), lower(?)) > 0
      OR instr(lower(t.customer_name), lower(?)) > 0
      OR instr(lower(t.subject), lower(?)) > 0
      OR EXISTS (
        SELECT 1 FROM support_email_messages searched
        WHERE searched.thread_id = t.id AND instr(lower(searched.body_text), lower(?)) > 0
      )
    )`;
    bindings.push(options.query, options.query, options.query, options.query);
  }
  if (options.assignee) {
    if (options.assignee === 'unassigned') searchSql += ' AND t.assigned_staff_id IS NULL';
    else {
      searchSql += ' AND t.assigned_staff_id = ?';
      bindings.push(options.assignee.startsWith('staff:') ? options.assignee.slice(6) : options.assignee);
    }
  }
  if (options.unreadOnly) {
    searchSql += ' AND (sr.last_read_at IS NULL OR t.last_incoming_at > sr.last_read_at)';
  }
  if (options.quickFilter) {
    searchSql += " AND t.status = 'unread'";
    if (options.quickFilter === 'overdue') {
      searchSql += ' AND julianday(t.last_incoming_at) <= julianday(?)';
      bindings.push(new Date(Date.now() - 60 * 60 * 1000).toISOString());
    }
  }
  return { statusSql, searchSql, bindings };
}

export async function querySupportEmailThreads(
  db: D1Database,
  options: SupportEmailQueryOptions,
): Promise<{ items: SupportEmailListItem[]; total: number; unread: number }> {
  const { statusSql, searchSql, bindings: filterBindings } = buildEmailFilterClause(options);
  const bindings: Array<string | number> = [options.staffId, ...filterBindings, options.limit];
  const hasOffset = options.offset !== undefined;
  if (hasOffset) bindings.push(options.offset!);
  const emailRows = await db.prepare(
    `SELECT t.id, t.customer_email, t.customer_name, t.subject, t.status, t.revision,
            COUNT(*) OVER() AS total_count,
            SUM(CASE WHEN t.status = 'unread' THEN 1 ELSE 0 END) OVER() AS unread_count,
            t.assigned_staff_id,
            (SELECT name FROM staff_members sm WHERE sm.id = t.assigned_staff_id) AS assigned_staff_name,
            t.last_message_at, t.last_incoming_at, t.last_outgoing_at,
            CASE
              WHEN sr.last_read_at IS NULL OR t.last_incoming_at > sr.last_read_at
              THEN 1 ELSE 0
            END AS is_unread_for_staff,
            (SELECT body_text FROM support_email_messages m
             WHERE m.thread_id = t.id ORDER BY m.created_at DESC LIMIT 1) AS preview
     FROM support_email_threads t
     LEFT JOIN inbox_staff_reads sr
       ON sr.channel = 'email'
      AND sr.conversation_id = t.id
      AND sr.staff_id = ?
     WHERE ${statusSql} ${searchSql}
     /* 一覧の並びは LINE と同じく「未読が先 → 最新の受信・送信が新しい順」。
        未読は赤い点と同じ定義 (担当者の既読位置より新しい受信がある)。 */
     ORDER BY is_unread_for_staff DESC, t.last_message_at DESC, t.id DESC
     LIMIT ? ${hasOffset ? 'OFFSET ?' : ''}`,
  ).bind(...bindings).all<EmailThreadRow & { is_unread_for_staff: number }>();
  const total = emailRows.results[0]?.total_count ?? 0;
  const unread = emailRows.results[0]?.unread_count ?? 0;
  const items: SupportEmailListItem[] = emailRows.results.map((row) => ({
    id: `email:${row.id}`,
    threadId: row.id,
    channel: 'email',
    customerName: row.customer_name || row.customer_email,
    customerIdentifier: row.customer_email,
    subject: row.subject,
    preview: row.preview || '(本文なし)',
    status: row.status,
    revision: row.revision,
    assignedStaffId: row.assigned_staff_id,
    assignedStaffName: row.assigned_staff_name,
    lastMessageAt: row.last_message_at,
    lastIncomingAt: row.last_incoming_at,
    lastOutgoingAt: row.last_outgoing_at,
    isUnread: Boolean(row.is_unread_for_staff),
  }));
  return { items, total, unread };
}

export async function querySupportEmailCounts(
  db: D1Database,
  options: { staffId: string; status?: string; query: string; assignee?: string; unreadOnly: boolean },
): Promise<{
  all: number;
  reply: number;
  overdue: number;
  byStatus: { unread: number; in_progress: number; on_hold: number; resolved: number };
}> {
  const overdueThreshold = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const baseFilter = buildEmailFilterClause({
    status: 'all',
    query: options.query,
    assignee: options.assignee,
    unreadOnly: options.unreadOnly,
  });
  const byStatusRow = await db.prepare(
    `SELECT
       SUM(CASE WHEN t.status = 'unread' THEN 1 ELSE 0 END) AS unread_count,
       SUM(CASE WHEN t.status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress_count,
       SUM(CASE WHEN t.status = 'on_hold' THEN 1 ELSE 0 END) AS on_hold_count,
       SUM(CASE WHEN t.status = 'resolved' THEN 1 ELSE 0 END) AS resolved_count
     FROM support_email_threads t
     LEFT JOIN inbox_staff_reads sr
       ON sr.channel = 'email'
      AND sr.conversation_id = t.id
      AND sr.staff_id = ?
     WHERE ${baseFilter.statusSql} ${baseFilter.searchSql}`,
  ).bind(options.staffId, ...baseFilter.bindings).first<{
    unread_count: number | null;
    in_progress_count: number | null;
    on_hold_count: number | null;
    resolved_count: number | null;
  }>();

  const statusFilter = buildEmailFilterClause({
    status: options.status || 'all',
    query: options.query,
    assignee: options.assignee,
    unreadOnly: options.unreadOnly,
  });
  const quickRow = await db.prepare(
    `SELECT COUNT(*) AS all_count,
            SUM(CASE WHEN t.status = 'unread' THEN 1 ELSE 0 END) AS reply_count,
            SUM(CASE WHEN t.status = 'unread'
                  AND julianday(t.last_incoming_at) <= julianday(?)
                THEN 1 ELSE 0 END) AS overdue_count
     FROM support_email_threads t
     LEFT JOIN inbox_staff_reads sr
       ON sr.channel = 'email'
      AND sr.conversation_id = t.id
      AND sr.staff_id = ?
     WHERE ${statusFilter.statusSql} ${statusFilter.searchSql}`,
  ).bind(overdueThreshold, options.staffId, ...statusFilter.bindings).first<{
    all_count: number | null;
    reply_count: number | null;
    overdue_count: number | null;
  }>();

  return {
    all: quickRow?.all_count ?? 0,
    reply: quickRow?.reply_count ?? 0,
    overdue: quickRow?.overdue_count ?? 0,
    byStatus: {
      unread: byStatusRow?.unread_count ?? 0,
      in_progress: byStatusRow?.in_progress_count ?? 0,
      on_hold: byStatusRow?.on_hold_count ?? 0,
      resolved: byStatusRow?.resolved_count ?? 0,
    },
  };
}

supportInbox.get('/api/support/inbox', requireRole('owner', 'admin', 'staff'), async (c) => {
  try {
    const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
    const channel = c.req.query('channel') || 'all';
    const parsedAccount = parseInboxAccountQuery(key => c.req.query(key));
    if (!parsedAccount.ok) return c.json({ success: false, error: 'LINEアカウントを確認してください' }, 400);
    const accountId = parsedAccount.accountId;
    if (accountId && !scope.allowedAccountIds.includes(accountId)) return fail(c, 404, 'LINE_ACCOUNT_NOT_FOUND');
    const assignee = c.req.query('assignee');
    const unreadOnly = c.req.query('unreadOnly') === '1' || c.req.query('unreadOnly') === 'true';
    const quickFilter = c.req.query('quickFilter');
    if (quickFilter && quickFilter !== 'reply' && quickFilter !== 'overdue') {
      return c.json({ success: false, error: 'invalid_quick_filter' }, 400);
    }
    // これらの絞込はメール一覧に限り、LINE は /api/chats で扱う。
    if ((assignee || unreadOnly || quickFilter) && channel !== 'email') {
      return c.json({ success: false, error: 'email_channel_required' }, 400);
    }
    const status = c.req.query('status') || 'open';
    const query = (c.req.query('q') || '').trim();
    const { limit, offset } = parseOffsetPaging({ limit: c.req.query('limit') || undefined, offset: c.req.query('offset') || undefined }, { defaultLimit: 100, limitPolicy: { format: 'integer-prefix', fallback: 'falsy', minimum: 1, maximum: 200 }, offsetPolicy: { format: 'integer-prefix', fallback: 'falsy', minimum: 0 } });
    // LINEとメールを待ち時間順で統合してからページを切るため、要求ページの末尾まで
    // 両方の候補を取得する。1回に読む件数は従来どおり最大200件に抑える。
    const fetchLimit = Math.min(200, limit + offset);
    const items: Array<Record<string, unknown>> = [];
    let emailTotal = 0;
    let emailUnread = 0;
    let lineTotal = 0;

    // 所属のない共有メールは、店舗を選んだ一覧や統括権限のない一覧には含めない。
    if (channel !== 'line' && !accountId && canReadHqSharedEmail(c.get('staff'), scope)) {
      const emailResult = await querySupportEmailThreads(c.env.DB, {
        staffId: c.get('staff').id,
        status,
        query,
        assignee,
        unreadOnly,
        quickFilter,
        limit: channel === 'email' ? limit : fetchLimit,
        offset: channel === 'email' ? offset : undefined,
      });
      emailTotal = emailResult.total;
      emailUnread = emailResult.unread;
      items.push(...emailResult.items);
    }

    if (channel !== 'email' && status !== 'resolved' && status !== 'in_progress' && status !== 'on_hold') {
      const line = await computeUnansweredInbox(c.env.DB, {
        q: query || undefined,
        page: 1,
        pageSize: fetchLimit,
        allowedAccountIds: accountId ? [accountId] : scope.allowedAccountIds,
        canSeeUnassigned: accountId ? false : scope.canSeeUnassigned,
      });
      lineTotal = line.total;
      for (const row of line.rows) {
        items.push({
          id: `line:${row.friendId}`,
          threadId: row.friendId,
          channel: 'line',
          customerName: row.displayName || '(名前なし)',
          customerIdentifier: row.accountName,
          subject: 'LINEお問い合わせ',
          preview: lineMessagePreview(row.lastIncomingType, row.lastIncomingContent),
          status: 'unread',
          lastMessageAt: row.lastIncomingAt,
          lastIncomingAt: row.lastIncomingAt,
          lastOutgoingAt: row.lastManualAt,
          pictureUrl: row.pictureUrl,
          accountName: row.accountName,
        });
      }
    }

    // channel=email は受信箱の左の一覧に混ぜる分。口側の ORDER BY
    // (未読が先・新しい順) のまま出し、ここでは並べ替えない。
    // 混ぜた2出どころ (LINE は /api/chats) はどちらも同じ決まり。
    if (channel !== 'email') {
      const statusPriority = { unread: 0, in_progress: 1, on_hold: 2, resolved: 3 } as const;
      items.sort((a, b) => {
        const priority = statusPriority[a.status as keyof typeof statusPriority]
          - statusPriority[b.status as keyof typeof statusPriority];
        if (priority !== 0) return priority;
        // 対応漏れを防ぐため、同じ状態では待ち時間が長い顧客を先頭にする。
        return String(a.lastIncomingAt).localeCompare(String(b.lastIncomingAt));
      });
    }
    const oldest = items.reduce<string | null>((value, item) => {
      const at = String(item.lastIncomingAt || '');
      return !at ? value : value === null || at < value ? at : value;
    }, null);
    return c.json({
      success: true,
      data: buildCursorListResponse({ items: channel === 'email' ? items : paginateSupportInboxItems(items, offset, limit),
        summary: {
          total: lineTotal + emailTotal,
          line: lineTotal,
          email: emailTotal,
          emailUnread,
          oldestWaitMinutes: oldest
            ? Math.max(0, Math.floor((Date.now() - new Date(oldest).getTime()) / 60_000))
            : null,
        }, paging: { limit }, sort: [] }),
    });
  } catch (error) {
    throw error;
  }
});

supportInbox.use('/api/support/email/*', async (c, next) => {
  const staff = c.get('staff');
  if (!hasHqMailRole(staff)) {
    return c.json({ success: false, error: HQ_MAIL_FORBIDDEN_ERROR }, 403);
  }
  const scope = await getVisibleLineAccountScope(c.env.DB, staff);
  if (!scope.canSeeUnassigned) {
    return fail(c, 404, 'THREAD_NOT_FOUND');
  }
  return next();
});

/*
 * PERF-11: メッセージの区切り位置。<created_at>~<id> の形で、
 * 同じ created_at が並んでも id で順を切れる。
 */
function encodeMessageCursor(createdAt: string, id: string): string {
  return `${createdAt}~${id}`;
}
function parseMessageCursor(raw: string | undefined): { createdAt: string; id: string } | null | undefined {
  if (raw === undefined || raw === '') return undefined;
  const sep = raw.indexOf('~');
  if (sep <= 0 || sep === raw.length - 1 || raw.length > 1024) return null;
  return { createdAt: raw.slice(0, sep), id: raw.slice(sep + 1) };
}

export async function handleGetSupportEmailThread(c: Context<Env>) {
  const id = c.req.param('id');
  if (!id) return fail(c, 404, 'THREAD_NOT_FOUND');
  const thread = await c.env.DB.prepare(
    `SELECT id, customer_email, customer_name, subject, status, assigned_staff_id, notes,
            last_message_at, last_incoming_at, last_outgoing_at, resolved_at, revision
     FROM support_email_threads WHERE id = ?`,
  ).bind(id).first();
  if (!thread) return fail(c, 404, 'THREAD_NOT_FOUND');
  /*
    PERF-11: 毎回全件は返さない。初回は新しい側から limit 件、
    before= で古い履歴、after= で新着の差分を取る。
    返す messages は常に created_at 昇順。
  */
  const parsedLimit = listQueryNumber(c.req.query('limit'), Number.NaN);
  const limit = Number.isSafeInteger(parsedLimit) && parsedLimit > 0
    ? Math.min(parsedLimit, 200)
    : 100;
  const before = parseMessageCursor(c.req.query('before'));
  const after = parseMessageCursor(c.req.query('after'));
  if (before === null || after === null || (before && after)) {
    return c.json({ success: false, error: '続きの位置が正しくありません', code: 'cursor_invalid' }, 400);
  }
  const messageSelect = `SELECT id, direction, sender_email, sender_name, recipient_email, subject,
            body_text, sent_by_staff_id,
            (SELECT name FROM staff_members sm WHERE sm.id = support_email_messages.sent_by_staff_id) AS sent_by_staff_name,
            created_at
     FROM support_email_messages`;
  type MessageRow = {
    id: string; direction: string; sender_email: string; sender_name: string | null;
    recipient_email: string; subject: string; body_text: string; sent_by_staff_id: string | null;
    sent_by_staff_name: string | null; created_at: string;
  };
  let messages: MessageRow[];
  let hasMoreOlder = false;
  if (after) {
    // 新着差分。上側で切れたら次の取り直しが newestCursor から続く。
    const rows = await c.env.DB.prepare(
      `${messageSelect}
       WHERE thread_id = ? AND (created_at > ? OR (created_at = ? AND id > ?))
       ORDER BY created_at ASC, id ASC LIMIT ?`,
    ).bind(id, after.createdAt, after.createdAt, after.id, limit).all<MessageRow>();
    messages = rows.results;
    // 前の履歴が残っているかはここでは調べない。画面は開いたときの値を持つ。
    const older = await c.env.DB.prepare(
      `SELECT 1 AS x FROM support_email_messages
       WHERE thread_id = ? AND (created_at < ? OR (created_at = ? AND id < ?)) LIMIT 1`,
    ).bind(id, after.createdAt, after.createdAt, after.id).first();
    hasMoreOlder = older !== null;
  } else {
    const cursorFilter = before
      ? 'AND (created_at < ? OR (created_at = ? AND id < ?))'
      : '';
    const rows = await c.env.DB.prepare(
      `${messageSelect}
       WHERE thread_id = ? ${cursorFilter}
       ORDER BY created_at DESC, id DESC LIMIT ?`,
    ).bind(
      id,
      ...(before ? [before.createdAt, before.createdAt, before.id] : []),
      limit + 1,
    ).all<MessageRow>();
    hasMoreOlder = rows.results.length > limit;
    messages = rows.results.slice(0, limit).reverse();
  }
  const total = await c.env.DB.prepare(
    'SELECT COUNT(*) AS c FROM support_email_messages WHERE thread_id = ?',
  ).bind(id).first<{ c: number }>();
  const responseItems = messages;
  return c.json({
    success: true,
    data: buildOffsetListResponse({ thread,
      messages: responseItems,
      total: total?.c ?? messages.length,
      hasMoreOlder,
      oldestCursor: messages.length ? encodeMessageCursor(messages[0].created_at, messages[0].id) : null,
      newestCursor: messages.length ? encodeMessageCursor(messages[messages.length - 1].created_at, messages[messages.length - 1].id) : null, items: responseItems, paging: { limit }, sort: [{ field: 'created_at', direction: 'asc' }, { field: 'id', direction: 'asc' }] }),
  });
}

supportInbox.get('/api/support/email/threads/:id', handleGetSupportEmailThread);

export async function handleMarkSupportEmailRead(c: Context<Env>) {
  const id = c.req.param('id');
  if (!id) return fail(c, 404, 'THREAD_NOT_FOUND');
  const thread = await c.env.DB
    .prepare(`SELECT last_incoming_at FROM support_email_threads WHERE id = ?`)
    .bind(id)
    .first<{ last_incoming_at: string | null }>();
  if (!thread) return fail(c, 404, 'THREAD_NOT_FOUND');
  if (thread.last_incoming_at) {
    await markInboxConversationRead(c.env.DB, {
      staffId: c.get('staff').id,
      channel: 'email',
      conversationId: id,
      lastReadAt: thread.last_incoming_at,
    });
  }
  return c.json({ success: true, data: { isUnread: false } });
}

supportInbox.post(
  '/api/support/email/threads/:id/read',
  requireRole('owner', 'admin', 'staff'),
  denyReadOnly(),
  inputJsonBoundary(),
  handleMarkSupportEmailRead,
);

export async function handleMarkAllSupportEmailRead(c: Context<Env>) {
  const now = new Date().toISOString();
  await c.env.DB
    .prepare(
      `INSERT INTO inbox_staff_reads
         (staff_id, channel, conversation_id, last_read_at, updated_at)
       SELECT ?, 'email', id, last_incoming_at, ?
       FROM support_email_threads
       WHERE last_incoming_at IS NOT NULL
       ON CONFLICT(staff_id, channel, conversation_id) DO UPDATE SET
         last_read_at = excluded.last_read_at,
         updated_at = excluded.updated_at`,
    )
    .bind(c.get('staff').id, now)
    .run();
  return c.json({ success: true, data: { marked: true } });
}

supportInbox.post(
  '/api/support/email/read-all',
  requireRole('owner', 'admin', 'staff'),
  denyReadOnly(),
  inputJsonBoundary(),
  handleMarkAllSupportEmailRead,
);

export async function handlePatchSupportEmailStatus(c: Context<Env>) {
  const id = c.req.param('id');
  if (!id) return fail(c, 404, 'THREAD_NOT_FOUND');
  const body: { status?: string; revision?: number; reason?: string } = await c.req
    .json<{ status?: string; revision?: number; reason?: string }>()
    .catch(() => ({}));
  if (!isInboxStatus(body.status)) {
    return inputError(c, { success: false, error: '対応状態が正しくありません' }, 400, ["status"]);
  }
  const staff = c.get('staff');
  const now = new Date().toISOString();
  const current = await c.env.DB.prepare(
    `SELECT status, revision, assigned_staff_id FROM support_email_threads WHERE id = ?`,
  ).bind(id).first<{ status: string; revision: number; assigned_staff_id: string | null }>();
  if (!current) return fail(c, 404, 'THREAD_NOT_FOUND');
  const expectedRevision = body.revision ?? current.revision;
  if (expectedRevision !== current.revision) {
    return c.json({
      success: false,
      error: 'ほかの担当者が先に更新しました。最新の内容を確認してください',
      code: 'REVISION_CONFLICT',
      data: { revision: current.revision },
    }, 409);
  }
  if (current.status === body.status) {
    return c.json({ success: true, data: { status: current.status, revision: current.revision } });
  }
  // 担当は「まだ誰も付いていないとき」だけ、操作した人を入れる。
  //
  // 選択した担当者を保存し、操作した staff.id で上書きしない。
  // 対応を変えるたびに担当が勝手に別の人へ移ってしまう。
  const nextRevision = expectedRevision + 1;
  const correlationId = crypto.randomUUID();
  const [result] = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE support_email_threads
       SET status = ?, assigned_staff_id = COALESCE(assigned_staff_id, ?),
           resolved_at = ?, revision = revision + 1, updated_at = ?
       WHERE id = ? AND revision = ?`,
    ).bind(body.status, staff.id, body.status === 'resolved' ? now : null, now, id, expectedRevision),
    inboxEventStatement(c.env.DB, {
      channel: 'email', conversationId: id, eventType: 'status',
      before: { status: current.status }, after: { status: body.status },
      actorStaffId: staff.id, reason: body.reason, correlationId, createdAt: now,
      guard: { table: 'support_email_threads', id, revision: nextRevision, updatedAt: now },
    }),
  ]);
  if (!result.meta.changes) {
    return c.json({
      success: false,
      error: 'ほかの担当者が先に更新しました。最新の内容を確認してください',
      code: 'REVISION_CONFLICT',
    }, 409);
  }
  return c.json({ success: true, data: { status: body.status, revision: nextRevision } });
}

supportInbox.patch('/api/support/email/threads/:id/status', requireRole('owner', 'admin', 'staff'), denyReadOnly(), inputJsonBoundary(), handlePatchSupportEmailStatus);

export async function handlePatchSupportEmailAssignee(c: Context<Env>) {
  const id = c.req.param('id');
  if (!id) return fail(c, 404, 'THREAD_NOT_FOUND');
  const body: { staffId?: string | null; revision?: number; reason?: string } = await c.req
    .json<{ staffId?: string | null; revision?: number; reason?: string }>()
    .catch(() => ({}));
  const staffId = body.staffId ? String(body.staffId) : null;

  const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
  if (!scope.canSeeUnassigned) return fail(c, 404, 'THREAD_NOT_FOUND');
  if (staffId && !await canAssignChatTo(c.env.DB, staffId, null, true)) {
    return inputError(c, { success: false, error: '担当者が見つかりません' }, 400, ["staffId"]);
  }

  const current = await c.env.DB.prepare(
    `SELECT assigned_staff_id, revision FROM support_email_threads WHERE id = ?`,
  ).bind(id).first<{ assigned_staff_id: string | null; revision: number }>();
  if (!current) return fail(c, 404, 'THREAD_NOT_FOUND');
  const expectedRevision = body.revision ?? current.revision;
  if (expectedRevision !== current.revision) {
    return c.json({ success: false, error: 'ほかの担当者が先に更新しました。最新の内容を確認してください', code: 'REVISION_CONFLICT' }, 409);
  }
  if (staffId === current.assigned_staff_id) {
    return c.json({ success: true, data: { assignedStaffId: staffId, revision: current.revision } });
  }
  const now = new Date().toISOString();
  const nextRevision = expectedRevision + 1;
  const [result] = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE support_email_threads
       SET assigned_staff_id = ?, revision = revision + 1, updated_at = ?
       WHERE id = ? AND revision = ?`,
    ).bind(staffId, now, id, expectedRevision),
    inboxEventStatement(c.env.DB, {
      channel: 'email', conversationId: id, eventType: 'assignment',
      before: { staffId: current.assigned_staff_id }, after: { staffId },
      actorStaffId: c.get('staff').id, reason: body.reason,
      correlationId: crypto.randomUUID(), createdAt: now,
      guard: { table: 'support_email_threads', id, revision: nextRevision, updatedAt: now },
    }),
  ]);
  if (!result.meta.changes) {
    return c.json({ success: false, error: 'ほかの担当者が先に更新しました。最新の内容を確認してください', code: 'REVISION_CONFLICT' }, 409);
  }
  return c.json({ success: true, data: { assignedStaffId: staffId, revision: nextRevision } });
}

/**
 * 担当を付け替える。LINE のトーク（`/api/chats/:id/operator`）と揃える。
 * `null` で未割り当てに戻せる。
 */
supportInbox.patch(
  '/api/support/email/threads/:id/assignee',
  requireRole('owner', 'admin', 'staff'),
  denyReadOnly(), requirePermission('/chats'),
  inputJsonBoundary(),
  handlePatchSupportEmailAssignee,
);

export async function handlePatchSupportEmailNotes(c: Context<Env>) {
  const id = c.req.param('id');
  if (!id) return fail(c, 404, 'THREAD_NOT_FOUND');
  const body: { notes?: string; revision?: number; reason?: string } = await c.req
    .json<{ notes?: string; revision?: number; reason?: string }>()
    .catch(() => ({}));
  const notes = (body.notes ?? '').trim();
  if (notes.length > 10_000) {
    return inputError(c, { success: false, error: '内部メモは10,000文字以内で入力してください' }, 400, ["notes"]);
  }
  const current = await c.env.DB.prepare(
    `SELECT notes, revision FROM support_email_threads WHERE id = ?`,
  ).bind(id).first<{ notes: string | null; revision: number }>();
  if (!current) return fail(c, 404, 'THREAD_NOT_FOUND');
  const expectedRevision = body.revision ?? current.revision;
  if (expectedRevision !== current.revision) {
    return c.json({ success: false, error: 'ほかの担当者が先に更新しました。最新の内容を確認してください', code: 'REVISION_CONFLICT' }, 409);
  }
  if (notes === (current.notes ?? '')) {
    return c.json({ success: true, data: { notes, revision: current.revision } });
  }
  const now = new Date().toISOString();
  const nextRevision = expectedRevision + 1;
  const guard = { table: 'support_email_threads' as const, id, revision: nextRevision, updatedAt: now };
  const statements = [
    c.env.DB.prepare(
      `UPDATE support_email_threads
       SET notes = ?, revision = revision + 1, updated_at = ?
       WHERE id = ? AND revision = ?`,
    ).bind(notes || null, now, id, expectedRevision),
    inboxEventStatement(c.env.DB, {
      channel: 'email', conversationId: id, eventType: 'note',
      before: { hasNote: Boolean(current.notes) }, after: { hasNote: Boolean(notes) },
      actorStaffId: c.get('staff').id, reason: body.reason,
      correlationId: crypto.randomUUID(), createdAt: now, guard,
    }),
  ];
  if (notes) {
    statements.push(inboxNoteStatement(c.env.DB, {
      channel: 'email', conversationId: id, body: notes,
      actorStaffId: c.get('staff').id, createdAt: now, guard,
    }));
  }
  const [result] = await c.env.DB.batch(statements);
  if (!result.meta.changes) {
    return c.json({ success: false, error: 'ほかの担当者が先に更新しました。最新の内容を確認してください', code: 'REVISION_CONFLICT' }, 409);
  }
  return c.json({ success: true, data: { notes, revision: nextRevision } });
}

supportInbox.patch(
  '/api/support/email/threads/:id/notes',
  requireRole('owner', 'admin', 'staff'),
  denyReadOnly(),
  inputJsonBoundary(),
  handlePatchSupportEmailNotes,
);

export async function handleGetSupportEmailEvents(c: Context<Env>) {
  const id = c.req.param('id');
  if (!id) return fail(c, 404, 'THREAD_NOT_FOUND');
  const exists = await c.env.DB.prepare(`SELECT 1 FROM support_email_threads WHERE id = ?`)
    .bind(id)
    .first();
  if (!exists) return fail(c, 404, 'THREAD_NOT_FOUND');
  const rows = await c.env.DB.prepare(
    `SELECT id, event_type, before_json, after_json, actor_staff_id,
            (SELECT name FROM staff_members sm WHERE sm.id = e.actor_staff_id) AS actor_staff_name,
            reason, correlation_id, created_at
     FROM inbox_conversation_events e
     WHERE channel = 'email' AND conversation_id = ?
     ORDER BY created_at DESC, id DESC LIMIT 200`,
  ).bind(id).all<Record<string, unknown>>();
  return c.json({
    success: true,
    data: rows.results.map((row) => ({
      id: row.id,
      eventType: row.event_type,
      before: row.before_json ? JSON.parse(String(row.before_json)) : null,
      after: row.after_json ? JSON.parse(String(row.after_json)) : null,
      actorStaffId: row.actor_staff_id,
      actorStaffName: row.actor_staff_name,
      reason: row.reason,
      correlationId: row.correlation_id,
      createdAt: row.created_at,
    })),
  });
}

supportInbox.get(
  '/api/support/email/threads/:id/events',
  requireRole('owner', 'admin', 'staff'),
  handleGetSupportEmailEvents,
);

export async function handlePostSupportEmailReply(c: Context<Env>) {
  const id = c.req.param('id');
  if (!id) return fail(c, 404, 'THREAD_NOT_FOUND');
  const idempotencyKey = c.req.header('Idempotency-Key')?.trim();
  if (!isValidIdempotencyKey(idempotencyKey)) {
    return inputError(c, { success: false, error: '有効なIdempotency-Keyが必要です' }, 400, []);
  }
  const body: { body?: string; revision?: number } = await c.req
    .json<{ body?: string; revision?: number }>()
    .catch(() => ({}));
  const content = body.body?.trim() || '';
  if (!content || content.length > 50_000) {
    return inputError(c, { success: false, error: '本文は1〜50,000文字で入力してください' }, 400, ["body"]);
  }
  let leaseAcquired = false;
  try {
    const thread = await c.env.DB.prepare(
      `SELECT revision FROM support_email_threads WHERE id = ?`,
    ).bind(id).first<{ revision: number }>();
    if (!thread) return fail(c, 404, 'THREAD_NOT_FOUND');
    if (body.revision !== undefined && body.revision !== thread.revision) {
      return c.json({
        success: false,
        error: 'ほかの担当者が先に更新しました。最新の会話を確認してください',
        code: 'REVISION_CONFLICT',
        data: { revision: thread.revision },
      }, 409);
    }
    const leaseNow = new Date();
    const lease = await acquireInboxReplyLease(c.env.DB, {
      channel: 'email', conversationId: id, staffId: c.get('staff').id,
      conversationRevision: thread.revision,
      now: leaseNow.toISOString(),
      expiresAt: new Date(leaseNow.getTime() + 60_000).toISOString(),
    });
    if (!lease.acquired) {
      return c.json({
        success: false,
        error: 'ほかの担当者が返信中です。送信せず、少し待って最新の会話を確認してください',
        code: 'REPLY_LEASE_CONFLICT',
        data: { staffId: lease.staffId, expiresAt: lease.expiresAt },
      }, 409);
    }
    leaseAcquired = true;
    const result = await sendSupportEmailReply(c.env, id, content, c.get('staff').id, idempotencyKey);
    return c.json({ success: true, data: result });
  } catch (error) {
    if (error instanceof Error && error.message === 'THREAD_NOT_FOUND') {
      return fail(c, 404, 'THREAD_NOT_FOUND');
    }
    if (error instanceof Error && error.message === 'INVALID_CUSTOMER_RECIPIENT') {
      return c.json({ success: false, error: '顧客のメールアドレスを確認できないため送信を停止しました' }, 409);
    }
    if (error instanceof Error && error.message === 'IDEMPOTENCY_KEY_CONFLICT') {
      return c.json({ success: false, error: '同じ送信キーを別の内容には使用できません' }, 409);
    }
    if (error instanceof Error && error.message === 'IDEMPOTENCY_IN_PROGRESS') {
      return c.json({ success: false, error: '前回の送信結果を確認中です。再送せず受信履歴を確認してください' }, 409);
    }
    logger.error("support_email.send_reply_failed");
    return c.json({ success: false, error: 'メール送信に失敗しました' }, 502);
  } finally {
    if (leaseAcquired) {
      await releaseInboxReplyLease(c.env.DB, {
        channel: 'email', conversationId: id, staffId: c.get('staff').id,
      }).catch(() => undefined);
    }
  }
}

supportInbox.post('/api/support/email/threads/:id/reply', requireRole('owner', 'admin', 'staff'), denyReadOnly(), inputJsonBoundary(), handlePostSupportEmailReply);
