import { containsText } from './text-search.js';
import { jstNow, toJstString } from './utils.js';
import { nextSupportTicketNo, type SupportPriority, type SupportStage } from './ops-support.js';

/** 契約前の方からのお問い合わせ。公式サイトのフォームか、専用アドレスへのメールで届く。 */

export interface InquiryAttachment { key: string; name: string; mimeType: string }

export interface InquiryRow {
  id: string;
  ticket_no: number;
  channel: 'form' | 'email';
  company: string;
  name: string;
  email: string;
  topic: string;
  subject: string;
  body: string;
  attachments: string;
  dropped_attachments: number;
  source: string | null;
  stage: SupportStage;
  priority: SupportPriority;
  spam_reason: string | null;
  thread_token: string;
  message_id: string | null;
  received_mail: 'none' | 'sent' | 'failed';
  first_replied_at: string | null;
  last_message_at: string;
  resolved_at: string | null;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
  reply_count: number;
}

export interface InquiryMessage {
  id: string;
  inquiry_id: string;
  author_kind: 'lead' | 'ops';
  author_name: string;
  body: string;
  attachments: string;
  dropped_attachments: number;
  delivery: 'received' | 'sending' | 'sent' | 'failed';
  next_stage: SupportStage | null;
  attempted_at: string | null;
  message_id: string | null;
  created_at: string;
}

/** 送信の途中で止まった返信は、この時間がたったら送れなかった物として扱い、送り直せるようにする。 */
export const INQUIRY_SEND_TIMEOUT_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const INQUIRY_KEEP_DAYS = 730;
const INQUIRY_SPAM_KEEP_DAYS = 30;

const SELECT = `SELECT i.*, (SELECT COUNT(*) FROM ops_inquiry_messages m WHERE m.inquiry_id = i.id AND m.author_kind = 'ops') AS reply_count FROM ops_inquiries i`;

export interface NewInquiry {
  requestId: string | null;
  channel: 'form' | 'email';
  company: string;
  name: string;
  email: string;
  topic: string;
  subject: string;
  body: string;
  bodyHash: string;
  source: string | null;
  spamReason: string | null;
  messageId: string | null;
  droppedAttachments?: number;
}

/** 1件を作る。同じ番号・同じメールがもう入っている時は、作らずに null を返す。 */
export async function createInquiry(db: D1Database, input: NewInquiry): Promise<InquiryRow | null> {
  const id = `inq_${crypto.randomUUID()}`;
  const now = jstNow();
  const ticketNo = await nextSupportTicketNo(db);
  const result = await db
    .prepare(`INSERT INTO ops_inquiries
                (id, ticket_no, request_id, channel, company, name, email, topic, subject, body, body_hash, dropped_attachments, source,
                 spam_reason, spam_at, thread_token, message_id, last_message_at, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT DO NOTHING`)
    .bind(id, ticketNo, input.requestId, input.channel, input.company, input.name, input.email, input.topic, input.subject,
      input.body, input.bodyHash, input.droppedAttachments ?? 0, input.source, input.spamReason, input.spamReason ? now : null,
      crypto.randomUUID().replaceAll('-', ''), input.messageId, now, now, now)
    .run();
  return result.meta?.changes ? getInquiry(db, id) : null;
}

export const getInquiry = (db: D1Database, id: string): Promise<InquiryRow | null> =>
  db.prepare(`${SELECT} WHERE i.id = ?`).bind(id).first<InquiryRow>();

export async function hasInquiryRequest(db: D1Database, requestId: string): Promise<boolean> {
  return (await db.prepare('SELECT 1 AS n FROM ops_inquiries WHERE request_id = ?').bind(requestId).first()) !== null;
}

/** もう取り込んだメールか。同じメールが2度届いても、1度だけ入れる。 */
export async function hasInquiryMail(db: D1Database, messageId: string): Promise<boolean> {
  return (await db
    .prepare('SELECT 1 AS n FROM ops_inquiries WHERE message_id = ?1 UNION ALL SELECT 1 FROM ops_inquiry_messages WHERE message_id = ?1 LIMIT 1')
    .bind(messageId).first()) !== null;
}

/** 返ってきたメールの行き先。送ったメールの印を先に見て、無ければ件名の受付番号と差出人の組で探す。 */
export async function findInquiryForMail(db: D1Database, input: { tokens: string[]; ticketNo: number | null; email: string }): Promise<InquiryRow | null> {
  for (const token of input.tokens) {
    const row = await db.prepare(`${SELECT} WHERE i.thread_token = ?`).bind(token).first<InquiryRow>();
    if (row) return row;
  }
  if (input.ticketNo === null) return null;
  return db.prepare(`${SELECT} WHERE i.ticket_no = ? AND i.email = ?`).bind(input.ticketNo, input.email).first<InquiryRow>();
}

/** 迷惑の疑いを決める材料。同じ文が1日のうちに別の件で届いているかと、前に迷惑メールにしたアドレスか。 */
export async function inquirySenderHistory(db: D1Database, email: string, bodyHash: string, now = new Date()): Promise<{ blocked: boolean; repeated: boolean }> {
  const row = await db
    .prepare(`SELECT EXISTS(SELECT 1 FROM ops_inquiry_blocked_senders WHERE email = ?) AS blocked,
                     EXISTS(SELECT 1 FROM ops_inquiries WHERE body_hash = ? AND julianday(created_at) >= julianday(?)) AS repeated`)
    .bind(email, bodyHash, toJstString(new Date(now.getTime() - DAY_MS)))
    .first<{ blocked: number; repeated: number }>();
  return { blocked: row?.blocked === 1, repeated: row?.repeated === 1 };
}

export async function listInquiries(
  db: D1Database,
  input: { spam: boolean; stage?: SupportStage | 'all'; priority?: SupportPriority; q?: string; sort?: 'newest' | 'oldest' | 'priority'; limit: number; offset: number },
): Promise<{ rows: InquiryRow[]; total: number }> {
  const where = [input.spam ? 'i.spam_reason IS NOT NULL' : 'i.spam_reason IS NULL'];
  const binds: unknown[] = [];
  if (input.stage && input.stage !== 'all') { where.push('i.stage = ?'); binds.push(input.stage); }
  if (input.priority) { where.push('i.priority = ?'); binds.push(input.priority); }
  const q = (input.q ?? '').trim();
  const numeric = q.replace(/^#?MB-?/i, '');
  if (/^\d+$/.test(numeric)) { where.push('i.ticket_no = ?'); binds.push(Number(numeric)); }
  else if (q) {
    where.push(`(${['i.subject', 'i.company', 'i.name', 'i.email'].map((column) => containsText(column)).join(' OR ')})`);
    binds.push(q, q, q, q);
  }
  const clause = `WHERE ${where.join(' AND ')}`;
  const order = input.sort === 'oldest'
    ? 'i.last_message_at ASC, i.ticket_no ASC'
    : `${input.sort === 'priority' ? "CASE i.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, " : ''}i.last_message_at DESC, i.ticket_no DESC`;
  const [list, count] = await Promise.all([
    db.prepare(`${SELECT} ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`).bind(...binds, input.limit, input.offset).all<InquiryRow>(),
    db.prepare(`SELECT COUNT(*) AS n FROM ops_inquiries i ${clause}`).bind(...binds).first<{ n: number }>(),
  ]);
  return { rows: list.results ?? [], total: count?.n ?? 0 };
}

export async function listInquiryMessages(db: D1Database, inquiryId: string): Promise<InquiryMessage[]> {
  const { results } = await db
    .prepare('SELECT * FROM ops_inquiry_messages WHERE inquiry_id = ? ORDER BY created_at ASC, id ASC')
    .bind(inquiryId).all<InquiryMessage>();
  return results ?? [];
}

/** お客さまからの続き。対応が終わっていても「未対応」へ戻し、左のメニューの件数に出す。 */
export async function addInquiryLeadMessage(
  db: D1Database,
  input: { inquiryId: string; authorName: string; body: string; messageId: string; droppedAttachments: number },
): Promise<string | null> {
  const id = crypto.randomUUID();
  const now = jstNow();
  const [inserted] = await db.batch([
    db.prepare(`INSERT INTO ops_inquiry_messages (id, inquiry_id, author_kind, author_name, body, dropped_attachments, delivery, message_id, created_at)
                VALUES (?, ?, 'lead', ?, ?, ?, 'received', ?, ?) ON CONFLICT DO NOTHING`)
      .bind(id, input.inquiryId, input.authorName, input.body, input.droppedAttachments, input.messageId, now),
    db.prepare(`UPDATE ops_inquiries SET stage = 'new', resolved_at = NULL, closed_at = NULL, last_message_at = ?, updated_at = ?
                 WHERE id = ? AND EXISTS (SELECT 1 FROM ops_inquiry_messages WHERE id = ?)`)
      .bind(now, now, input.inquiryId, id),
  ]);
  return inserted.meta?.changes ? id : null;
}

export async function setInquiryAttachments(db: D1Database, input: { inquiryId: string; messageId: string | null; attachments: InquiryAttachment[]; lost: number }): Promise<void> {
  const value = JSON.stringify(input.attachments);
  await (input.messageId
    ? db.prepare('UPDATE ops_inquiry_messages SET attachments = ?, dropped_attachments = dropped_attachments + ? WHERE id = ? AND inquiry_id = ?').bind(value, input.lost, input.messageId, input.inquiryId)
    : db.prepare('UPDATE ops_inquiries SET attachments = ?, dropped_attachments = dropped_attachments + ? WHERE id = ?').bind(value, input.lost, input.inquiryId)).run();
}

export async function setInquiryReceivedMail(db: D1Database, id: string, status: 'sent' | 'failed'): Promise<void> {
  await db.prepare('UPDATE ops_inquiries SET received_mail = ? WHERE id = ?').bind(status, id).run();
}

/** 返信を「送信中」で残す。同じ文を送っている最中なら、2通にならないよう作らない。 */
export async function beginInquiryReply(
  db: D1Database,
  input: { inquiryId: string; staffId: string; staffName: string; body: string; nextStage: SupportStage },
  now = new Date(),
): Promise<InquiryMessage | null> {
  const id = crypto.randomUUID();
  const at = toJstString(now);
  const result = await db
    .prepare(`INSERT INTO ops_inquiry_messages
                (id, inquiry_id, author_kind, author_staff_id, author_name, body, delivery, next_stage, attempted_at, created_at)
              SELECT ?, ?, 'ops', ?, ?, ?, 'sending', ?, ?, ?
               WHERE NOT EXISTS (SELECT 1 FROM ops_inquiry_messages
                                  WHERE inquiry_id = ? AND delivery = 'sending' AND julianday(attempted_at) >= julianday(?))`)
    .bind(id, input.inquiryId, input.staffId, input.staffName, input.body, input.nextStage, at, at,
      input.inquiryId, toJstString(new Date(now.getTime() - INQUIRY_SEND_TIMEOUT_MS)))
    .run();
  return result.meta?.changes ? getInquiryMessage(db, input.inquiryId, id) : null;
}

export const getInquiryMessage = (db: D1Database, inquiryId: string, id: string): Promise<InquiryMessage | null> =>
  db.prepare('SELECT * FROM ops_inquiry_messages WHERE id = ? AND inquiry_id = ?').bind(id, inquiryId).first<InquiryMessage>();

/** 送れなかった返信だけを、もう一度「送信中」にする。2人が同時に押しても1回だけ通る。 */
export async function retryInquiryReply(db: D1Database, inquiryId: string, id: string, now = new Date()): Promise<InquiryMessage | null> {
  const result = await db
    .prepare(`UPDATE ops_inquiry_messages SET delivery = 'sending', attempted_at = ?
               WHERE id = ? AND inquiry_id = ? AND author_kind = 'ops'
                 AND (delivery = 'failed' OR (delivery = 'sending' AND julianday(attempted_at) < julianday(?)))`)
    .bind(toJstString(now), id, inquiryId, toJstString(new Date(now.getTime() - INQUIRY_SEND_TIMEOUT_MS)))
    .run();
  return result.meta?.changes ? getInquiryMessage(db, inquiryId, id) : null;
}

/** 送った結果を残す。状態を進めて下書きを消すのは、送れた時だけ。 */
export async function finishInquiryReply(db: D1Database, message: InquiryMessage, sentMessageId: string | null): Promise<void> {
  const now = jstNow();
  if (sentMessageId === null) {
    await db.prepare("UPDATE ops_inquiry_messages SET delivery = 'failed' WHERE id = ?").bind(message.id).run();
    return;
  }
  const stage = message.next_stage ?? 'waiting';
  await db.batch([
    db.prepare("UPDATE ops_inquiry_messages SET delivery = 'sent', message_id = ? WHERE id = ?").bind(sentMessageId || null, message.id),
    db.prepare(`UPDATE ops_inquiries
                   SET first_replied_at = COALESCE(first_replied_at, ?1), last_message_at = ?1, updated_at = ?1,
                       stage = CASE WHEN last_message_at > ?2 THEN stage ELSE ?3 END,
                       resolved_at = CASE WHEN ?3 IN ('resolved', 'closed') AND last_message_at <= ?2 THEN COALESCE(resolved_at, ?1) ELSE resolved_at END,
                       closed_at = CASE WHEN ?3 = 'closed' AND last_message_at <= ?2 THEN COALESCE(closed_at, ?1) ELSE closed_at END
                 WHERE id = ?4`)
      // 送っている間にお客さまの続きが届いた時は「未対応」のまま残す。
      .bind(now, message.attempted_at ?? message.created_at, stage, message.inquiry_id),
    db.prepare('DELETE FROM ops_inquiry_drafts WHERE inquiry_id = ?').bind(message.inquiry_id),
  ]);
}

export async function updateInquiry(db: D1Database, id: string, patch: { stage?: SupportStage; priority?: SupportPriority }): Promise<InquiryRow | null> {
  const now = jstNow();
  const done = patch.stage === 'resolved' || patch.stage === 'closed';
  await db
    .prepare(`UPDATE ops_inquiries SET updated_at = ?1, stage = COALESCE(?2, stage), priority = COALESCE(?3, priority),
                 resolved_at = CASE WHEN ?2 IS NULL THEN resolved_at WHEN ?4 = 1 THEN COALESCE(resolved_at, ?1) ELSE NULL END,
                 closed_at = CASE WHEN ?2 IS NULL THEN closed_at WHEN ?2 = 'closed' THEN COALESCE(closed_at, ?1) ELSE NULL END
               WHERE id = ?5`)
    .bind(now, patch.stage ?? null, patch.priority ?? null, done ? 1 : 0, id)
    .run();
  return getInquiry(db, id);
}

/** 迷惑の疑いへ移す・お問い合わせに戻す。移した時はアドレスを覚え、戻した時は忘れる。 */
export async function setInquirySpam(db: D1Database, inquiry: InquiryRow, reason: string | null): Promise<InquiryRow | null> {
  const now = jstNow();
  await db.batch([
    db.prepare('UPDATE ops_inquiries SET spam_reason = ?, spam_at = ?, updated_at = ? WHERE id = ?').bind(reason, reason ? now : null, now, inquiry.id),
    reason
      ? db.prepare('INSERT INTO ops_inquiry_blocked_senders (email, created_at) VALUES (?, ?) ON CONFLICT(email) DO UPDATE SET created_at = excluded.created_at').bind(inquiry.email, now)
      : db.prepare('DELETE FROM ops_inquiry_blocked_senders WHERE email = ?').bind(inquiry.email),
  ]);
  return getInquiry(db, inquiry.id);
}

export const getInquiryDraft = (db: D1Database, inquiryId: string): Promise<{ body: string; updated_at: string } | null> =>
  db.prepare('SELECT body, updated_at FROM ops_inquiry_drafts WHERE inquiry_id = ?').bind(inquiryId).first();

export async function saveInquiryDraft(db: D1Database, input: { inquiryId: string; body: string; staffId: string }): Promise<{ body: string; updated_at: string } | null> {
  if (!input.body.trim()) {
    await db.prepare('DELETE FROM ops_inquiry_drafts WHERE inquiry_id = ?').bind(input.inquiryId).run();
    return null;
  }
  await db
    .prepare(`INSERT INTO ops_inquiry_drafts (inquiry_id, body, author_staff_id, updated_at) VALUES (?, ?, ?, ?)
              ON CONFLICT(inquiry_id) DO UPDATE SET body = excluded.body, author_staff_id = excluded.author_staff_id, updated_at = excluded.updated_at`)
    .bind(input.inquiryId, input.body, input.staffId, jstNow()).run();
  return getInquiryDraft(db, input.inquiryId);
}

/** 相手ごとの、終わっていない件数。迷惑の疑いは入っている数そのもの。 */
export async function openSupportCounts(db: D1Database): Promise<{ tenant: number; lead: number; spam: number }> {
  const row = await db
    .prepare(`SELECT (SELECT COUNT(*) FROM hq_support_requests WHERE stage NOT IN ('resolved', 'closed')) AS tenant,
                     (SELECT COUNT(*) FROM ops_inquiries WHERE spam_reason IS NULL AND stage NOT IN ('resolved', 'closed')) AS lead,
                     (SELECT COUNT(*) FROM ops_inquiries WHERE spam_reason IS NOT NULL) AS spam`)
    .first<{ tenant: number; lead: number; spam: number }>();
  return { tenant: row?.tenant ?? 0, lead: row?.lead ?? 0, spam: row?.spam ?? 0 };
}

/** 左のメニューの札に出す件数。申込は承認待ち、お問い合わせは未対応だけを数える。 */
export async function opsMenuCounts(db: D1Database): Promise<{ applications: number; support: number }> {
  const row = await db
    .prepare(`SELECT (SELECT COUNT(*) FROM registration_applications WHERE status = 'pending') AS applications,
                     (SELECT COUNT(*) FROM hq_support_requests WHERE stage = 'new')
                       + (SELECT COUNT(*) FROM ops_inquiries WHERE stage = 'new' AND spam_reason IS NULL) AS support`)
    .first<{ applications: number; support: number }>();
  return { applications: row?.applications ?? 0, support: row?.support ?? 0 };
}

export async function countRecentSpamInquiries(db: D1Database, since: Date): Promise<number> {
  const row = await db.prepare('SELECT COUNT(*) AS n FROM ops_inquiries WHERE spam_reason IS NOT NULL AND julianday(spam_at) >= julianday(?)')
    .bind(toJstString(since)).first<{ n: number }>();
  return row?.n ?? 0;
}

/** 保存期限を過ぎた物。最後のやり取りから2年、迷惑の疑いは30日。 */
export async function expiredInquiryIds(db: D1Database, now: Date, limit = 100): Promise<string[]> {
  const before = (days: number) => toJstString(new Date(now.getTime() - days * DAY_MS));
  const { results } = await db
    .prepare(`SELECT id FROM ops_inquiries
               WHERE julianday(last_message_at) < julianday(?) OR (spam_reason IS NOT NULL AND julianday(spam_at) < julianday(?))
               ORDER BY last_message_at LIMIT ?`)
    .bind(before(INQUIRY_KEEP_DAYS), before(INQUIRY_SPAM_KEEP_DAYS), limit).all<{ id: string }>();
  return (results ?? []).map((row) => row.id);
}

export async function deleteInquiry(db: D1Database, id: string): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM ops_inquiry_drafts WHERE inquiry_id = ?').bind(id),
    db.prepare('DELETE FROM ops_inquiry_messages WHERE inquiry_id = ?').bind(id),
    db.prepare('DELETE FROM ops_inquiries WHERE id = ?').bind(id),
  ]);
}

export async function forgetOldBlockedSenders(db: D1Database, now: Date): Promise<void> {
  await db.prepare('DELETE FROM ops_inquiry_blocked_senders WHERE julianday(created_at) < julianday(?)')
    .bind(toJstString(new Date(now.getTime() - INQUIRY_KEEP_DAYS * DAY_MS))).run();
}
