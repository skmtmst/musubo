import {
  threads,
  visible,
  latest,
  lastIncomingAt,
  newest,
  unread,
  storeEmailFilter,
  emailStatuses,
} from '../services/account-email-filter.js';
import { DAILY_LIMIT_TEXT, fetchStoreFile, plainNumbers, type FileFailure, REPLY_COLUMNS, replyState, sendStoreReply, visibleMessage, type ReplyRow } from '../features/store-mail/index.js';
import { denyReadOnly } from '../middleware/role-guard.js';
import { bumpAuthThrottle } from '@line-crm/db';
import type { AccountEmailAttachment } from '@line-crm/shared';
import type { Context, MiddlewareHandler } from 'hono';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { fail } from '../lib/fail.js';
import { inputJsonBoundary, validatedInputBody } from '../lib/input-errors.js';
import { parseOffsetPaging, buildCursorListResponse, buildOffsetListResponse } from '../lib/list-paging.js';

export const accountEmailInbox = new Hono<Env>();
/** その場で見られる物。ほかは保存だけにする。 */
const VIEWABLE = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf']);
/** 運営の代理ログインでは、お店のメールのつながりと返信に触らせない。 */
export const denyImpersonation: MiddlewareHandler<Env> = async (c, next) =>
  c.get('impersonation') ? c.json({ success: false, error: '代理ログイン中は、お店のメールの設定と返信はできません' }, 403) : next();
accountEmailInbox.get('/inbox', async (c) => {
  const q = c.req.query();
  const oldestFirst = q.sort === 'oldest';
  if (oldestFirst && Boolean(q.afterAt) !== Boolean(q.afterId)) return fail(c,400,'ページの指定を確認してください');
  const latestFirst = q.sort === 'latest';
  const order = oldestFirst ? 't.last_message_at ASC,t.id ASC' : latestFirst ? 't.last_message_at DESC,t.id DESC' : 'isUnread DESC,t.last_message_at DESC,t.id DESC';
  const { limit, offset } = parseOffsetPaging(q, { defaultLimit: 100, maxLimit: 200 });
  const filter = storeEmailFilter({
    statuses: emailStatuses(q.status),
    needsReply: oldestFirst || q.quickFilter === 'reply',
    matchUnassigned: !q.assignee || ['all', 'unassigned'].includes(q.assignee),
    query: q.q,
    unreadOnly: ['1', 'true'].includes(q.unreadOnly),
    overdue: q.quickFilter === 'overdue',
  });
  const cursorSql = oldestFirst && q.afterAt && q.afterId ? ' AND (t.last_message_at,t.id) > (?,?)' : '';
  const cursorBinds = cursorSql ? [q.afterAt,q.afterId] : [];
  const binds = [c.get('staff').id, c.req.param('accountId')!, ...filter.binds];
  const [rows, counts] = await c.env.DB.batch<Record<string, string | number | null>>([
    c.env.DB.prepare(
      `SELECT 'email:'||t.id AS id,t.id AS threadId,'email' AS channel,c.account_id AS accountId,c.id AS connectionId,
      coalesce(nullif(t.customer_name,''),t.customer_email) AS customerName,t.customer_email AS customerIdentifier,
      t.subject,t.status,t.revision,NULL AS assignedStaffId,NULL AS assignedStaffName,
      t.last_message_at AS lastMessageAt,${lastIncomingAt()} AS lastIncomingAt,NULL AS lastOutgoingAt,${REPLY_COLUMNS},
      ${unread()} AS isUnread, (SELECT substr(body_text,1,300) FROM account_email_messages WHERE id=${newest()}) AS preview
      ${filter.sql}${cursorSql} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ).bind(...binds, ...cursorBinds, oldestFirst ? limit+1 : limit, oldestFirst ? 0 : offset),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS total,COUNT(CASE WHEN ${unread()} THEN 1 END) AS unread,
      MIN(${lastIncomingAt()}) AS oldest ${filter.sql}`,
    ).bind(...binds),
  ]);
  const count = counts.results[0];
  return c.json({
    success: true,
    data: buildCursorListResponse({
      offset,
      nextOffset: !oldestFirst && offset + limit < Number(count.total) ? offset + limit : null,
      ...(oldestFirst?{nextCursor:rows.results.length>limit?{afterAt:String(rows.results[limit-1].lastMessageAt),afterId:String(rows.results[limit-1].threadId)}:null}:{}),
      items: rows.results.slice(0,limit).map(({ mailbox, account_name, customer_email, sender_email, login, failed_at, ...row }) => ({ ...row, preview: typeof row.preview === 'string' ? plainNumbers(row.preview) : row.preview, isUnread: !!row.isUnread,
        canReply: replyState({ mailbox, account_name, customer_email, sender_email, login, failed_at } as ReplyRow).canReply })),
      summary: {
        total: count.total,
        email: count.total,
        emailUnread: count.unread,
        line: 0,
        oldestWaitMinutes: count.oldest
          ? Math.max(0, Math.floor((Date.now() - Date.parse(String(count.oldest))) / 60_000))
          : null,
      },
      paging: { limit },
      sort: [...(latestFirst || oldestFirst ? [] : [{ field: 'isUnread', direction: 'desc' as const }]), { field: 'lastMessageAt', direction: oldestFirst ? 'asc' as const : 'desc' as const }, { field: 'threadId', direction: oldestFirst ? 'asc' as const : 'desc' as const }],
    }),
  });
});
accountEmailInbox.get('/threads/:id', async (c) => {
  const account = c.req.param('accountId')!;
  const id = c.req.param('id');
  const q = c.req.query();
  const { limit } = parseOffsetPaging(q, { defaultLimit: 100, maxLimit: 200 });
  const cursor = q.before || q.after;
  const parts = cursor?.split('~');
  if ((q.before && q.after) || (parts && (parts.length !== 2 || parts.some((p) => !p || p.length > 100))))
    return fail(c, 400, '続きの位置が正しくありません');
  const db = c.env.DB;
  const threadScope = `${threads} WHERE ${visible} AND t.id=?`;
  const order = q.after ? 'ASC' : 'DESC';
  const slice = `SELECT m.id FROM account_email_messages m JOIN (SELECT t.id ${threadScope}) t ON t.id=m.thread_id
    WHERE ${visibleMessage('m')} ${parts ? 'AND (m.created_at,m.id) ' + (q.after ? '>' : '<') + ' (?,?)' : ''}
    ORDER BY m.created_at ${order},m.id ${order} LIMIT ?`;
  const binds = [account, id, ...(parts || [])];
  const [threadRows, messageRows, files, totals] = await db.batch<Record<string, string | number | null>>([
    db
      .prepare(
        `SELECT t.id,c.id AS connection_id,t.customer_email,t.customer_name,t.subject,t.status,t.revision,
      NULL AS assigned_staff_id,NULL AS notes,t.last_message_at,${lastIncomingAt()} AS last_incoming_at,
      NULL AS last_outgoing_at,NULL AS resolved_at,${REPLY_COLUMNS} ${threadScope}`,
      )
      .bind(account, id),
    db
      .prepare(
        `SELECT m.id,m.direction,CASE m.direction WHEN 'incoming' THEN coalesce(t.sender_email,t.customer_email) ELSE c.mailbox END AS sender_email,CASE m.direction WHEN 'incoming' THEN t.customer_name END AS sender_name,
      CASE m.direction WHEN 'incoming' THEN c.mailbox ELSE t.customer_email END AS recipient_email,m.subject,m.body_text,m.sent_by_staff_id,m.sent_by_staff_name,m.created_at,
      CASE m.send_status WHEN 'sending' THEN 'unknown' ELSE m.send_status END AS send_status
      FROM account_email_messages m JOIN account_email_threads t ON t.id=m.thread_id
      JOIN account_email_connections c ON c.id=t.connection_id WHERE m.id IN (${slice}) ORDER BY m.created_at ${order},m.id ${order}`,
      )
      .bind(...binds, limit + 1),
    db
      .prepare(
        `SELECT message_id,id,filename,content_type AS contentType,size,
        EXISTS(SELECT 1 FROM account_email_attachment_parts p WHERE p.attachment_id=account_email_attachments.id) AS kept FROM account_email_attachments
      WHERE message_id IN (${slice}) ORDER BY rowid`,
      )
      .bind(...binds, limit),
    db
      .prepare(
        `SELECT COUNT(*) AS total,${q.after ? 'COUNT(CASE WHEN (created_at,id)<=(?,?) THEN 1 END)' : '0'} AS older FROM account_email_messages m WHERE thread_id IN (SELECT t.id ${threadScope}) AND ${visibleMessage('m')}`,
      )
      .bind(...(q.after && parts ? parts : []),account, id),
  ]);
  const row = threadRows.results[0];
  if (!row) return fail(c, 404, 'THREAD_NOT_FOUND');
  const { mailbox, account_name, sender_email, login, failed_at, ...thread } = row;
  const reply = replyState({ mailbox, account_name, customer_email: thread.customer_email, sender_email, login, failed_at } as ReplyRow);
  const page = messageRows.results.slice(0, limit);
  if (!q.after) page.reverse();
  const messages = page.map((m) => ({
    ...m,
    // 直す前に受け取ったメールにも、番号の文字（&#44; など）が残っている。
    body_text: m.direction === 'incoming' && typeof m.body_text === 'string' ? plainNumbers(m.body_text) : m.body_text,
    attachments: files.results.filter((f) => f.message_id === m.id).map((f): AccountEmailAttachment => ({
      id: String(f.id), filename: String(f.filename), contentType: String(f.contentType), size: Number(f.size), kept: !!f.kept,
      // 転送の店は、取り寄せる先が無い。
      access: !f.kept && !login ? 'shop_mail' : VIEWABLE.has(String(f.contentType)) ? 'view' : 'save',
    })),
  }));
  const position = (m: (typeof page)[number] | undefined) => (m ? m.created_at + '~' + m.id : null);
  return c.json({
    success: true,
    data: buildOffsetListResponse({
      accountId: account, connectionId: thread.connection_id, channel: 'email', ...reply,
      thread,
      messages,
      items: messages,
      total: Number(totals.results[0].total),
      oldestCursor: position(page[0]),
      newestCursor: position(page.at(-1)),
      hasMoreOlder: q.after ? Number(totals.results[0].older) > 0 : messageRows.results.length > limit,
      paging: { limit },
      sort: [{ field: 'created_at', direction: 'asc' }],
    }),
  });
});
function runLater(c: Context<Env>, work: Promise<unknown>): void { try { c.executionCtx.waitUntil(work); } catch { void work; } }
const FILE_FAILURES: Record<FileFailure, readonly [404 | 409 | 422 | 503, string, string]> = {
  not_found: [404, 'FILE_NOT_FOUND', '添付が見つかりません'],
  gone: [404, 'FILE_GONE', 'お店のメールに、このメールが見つかりません'],
  login_failed: [409, 'LOGIN_FAILED', 'お店のメールに入れませんでした。設定の「連携」でつなぎ直してください'],
  unsafe: [422, 'FILE_UNSAFE', '安全を確かめられないファイルのため、開けません'],
  unavailable: [503, 'NOT_FETCHED', 'お店のメールから取り寄せられませんでした。時間をおいて、もう一度お試しください'],
};

/** musubo に中身が残っている添付。無い時は null。 */
async function keptFile(c: Context<Env>): Promise<{ filename: string; contentType: string; content: Blob } | null> {
  const rows = await c.env.DB.prepare(
    `SELECT a.filename,a.content_type,p.content FROM account_email_attachments a
      JOIN account_email_messages m ON m.id=a.message_id JOIN account_email_threads t ON t.id=m.thread_id
      JOIN account_email_connections c ON c.id=t.connection_id
      JOIN account_email_attachment_parts p ON p.attachment_id=a.id
      WHERE ${visible} AND a.id=? ORDER BY p.part`,
  ).bind(c.req.param('accountId'), c.req.param('id')).all<{ filename: string; content_type: string; content: ArrayBuffer | number[] }>();
  const file = rows.results[0];
  return file ? { filename: file.filename, contentType: file.content_type,
    content: new Blob(rows.results.map((row) => row.content instanceof ArrayBuffer ? row.content : new Uint8Array(row.content))) } : null;
}

const sendFile = (view: boolean) => async (c: Context<Env>) => {
  const accountId = c.req.param('accountId')!;
  const id = c.req.param('id')!;
  const audit = (count: number) => c.set('outputAudit', { count, accountId, targetId: id });
  audit(0);
  if (view) {
    const type = await c.env.DB.prepare(`SELECT a.content_type FROM account_email_attachments a JOIN account_email_messages m ON m.id=a.message_id
      JOIN account_email_threads t ON t.id=m.thread_id JOIN account_email_connections c ON c.id=t.connection_id WHERE ${visible} AND a.id=?`).bind(accountId, id).first<{ content_type: string }>();
    if (!type) return fail(c, 404, '添付が見つかりません');
    if (!VIEWABLE.has(type.content_type)) return fail(c, 400, 'この添付は、保存してから開いてください');
    if (await bumpAuthThrottle(c.env.DB, `sensitive:store-mail-view:${c.get('staff').id}`, 60_000) > 30) {
      return c.json({ success: false, code: 'rate_limited', error: 'しばらく待ってからもう一度お試しください' }, 429);
    }
  }
  const work = (async () => await keptFile(c) ?? await fetchStoreFile(c.env, accountId, id, c.req.raw.signal))();
  // 画面を閉じても片付けまで終え、次に取り寄せる人を待たせない。
  runLater(c, work.catch(() => undefined));
  const file = await work;
  if (typeof file === 'string') {
    const [status, code, error] = FILE_FAILURES[file];
    return c.json({ success: false, code, error }, status);
  }
  audit(1);
  return new Response(file.content, {
    headers: {
      'Content-Type': view ? file.contentType : 'application/octet-stream',
      'Content-Disposition': `${view ? 'inline' : 'attachment'}; filename*=UTF-8''` + encodeURIComponent(file.filename),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
};
/** 受信箱を見るだけの鍵の人には、添付の中身を渡さない。 */
const canHandleInbox: MiddlewareHandler<Env> = async (c, next) => {
  const staff = c.get('staff');
  return ['owner', 'admin'].includes(staff.role) || staff.hqRole === 'operator' || staff.permissionKeys?.includes('/chats') ? next() : c.json({ success: false, error: 'この操作を実行する権限がありません' }, 403);
};
accountEmailInbox.get('/attachments/:id', denyReadOnly(), canHandleInbox, denyImpersonation, sendFile(false));
accountEmailInbox.get('/attachments/:id/view', denyReadOnly(), canHandleInbox, denyImpersonation, sendFile(true));
accountEmailInbox.patch(
  '/threads/:id/status',
  denyReadOnly(),
  inputJsonBoundary({ status: ['string'], expectedRevision: ['number'] }, { maxBytes: 2048 }),
  async (c) => {
    const { status, expectedRevision } = validatedInputBody(c) as { status: string; expectedRevision: number };
    if (
      !emailStatuses('all').includes(status) ||
      !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 1
    )
      return fail(c, 400, '対応状況と版番号を確認してください');
    const account = c.req.param('accountId')!;
    const id = c.req.param('id');
    const target = `SELECT t.id ${threads} WHERE ${visible} AND t.id=?`;
    const row = await c.env.DB.prepare(
      `UPDATE account_email_threads SET status=?,revision=revision+1
    WHERE id IN (${target}) AND revision=? RETURNING status,revision`,
    )
      .bind(status, account, id, expectedRevision)
      .first();
    if (!row) {
      if (!(await c.env.DB.prepare(target).bind(account, id).first()))
        return fail(c, 404, 'THREAD_NOT_FOUND');
      return fail(c, 409, '新しいメールか変更が届いています。読み直してください');
    }
    return c.json({ success: true, data: row });
  },
);
const REPLY_FAILURES = {
  not_found: [404, 'THREAD_NOT_FOUND', '会話が見つかりません'],
  blocked: [409, 'REPLY_BLOCKED', 'この会話には、ここから返信できません。読み直してください'],
  daily_limit: [429, 'DAILY_LIMIT', DAILY_LIMIT_TEXT],
  login_failed: [409, 'LOGIN_FAILED', 'お店のメールに入れませんでした。設定の「連携」でつなぎ直してください'],
  sending: [409, 'SENDING', 'まだ送っています。1分ほど待ってから、もう一度押してください'],
  not_sent: [503, 'NOT_SENT', '返信を送れませんでした。時間をおいて、もう一度お試しください'],
} as const;
accountEmailInbox.post('/threads/:id/replies', denyReadOnly(), denyImpersonation, inputJsonBoundary({ text: ['string'], requestId: ['string'] }, { maxBytes: 64 * 1024 }), async (c) => {
  const { text, requestId } = validatedInputBody(c) as { text?: string; requestId?: string };
  const body = text?.trim() ?? '';
  if (!body || body.length > 10_000 || !/^[0-9a-f-]{36}$/.test(requestId ?? '')) return fail(c, 400, '返信の文を確認してください');
  const staff = c.get('staff');
  const later = (work: Promise<unknown>) => runLater(c, work);
  const work = sendStoreReply(c.env, { accountId: c.req.param('accountId')!, threadId: c.req.param('id'), requestId: requestId!, text: body, staff: { id: staff.id, name: staff.name } }, later);
  // 画面を閉じても、送り終わって結果を残すまで続ける。
  later(work.catch(() => undefined));
  const result = await work;
  if (typeof result === 'object') return c.json({ success: true, data: { messageId: result.messageId, sendStatus: result.status } });
  const [status, code, error] = REPLY_FAILURES[result];
  return c.json({ success: false, code, error }, status);
});
async function markRead(c: Context<Env>) {
  const id = c.req.param('id');
  const result = await c.env.DB.prepare(
    `INSERT INTO account_email_reads(thread_id,staff_id,last_message_id)
      SELECT t.id,?,${latest()} ${threads} WHERE ${visible} ${id ? 'AND t.id=?' : ''}
      ON CONFLICT(thread_id,staff_id) DO UPDATE SET last_message_id=excluded.last_message_id`,
  )
    .bind(c.get('staff').id, c.req.param('accountId'), ...(id ? [id] : []))
    .run();
  if (id && !result.meta.changes) return fail(c, 404, 'THREAD_NOT_FOUND');
  return c.json({ success: true, data: { marked: true, isUnread: false } });
}
accountEmailInbox.post('/threads/:id/read', denyReadOnly(), inputJsonBoundary(), markRead);
accountEmailInbox.post('/read-all', denyReadOnly(), inputJsonBoundary(), markRead);
