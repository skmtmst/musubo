import { decryptCredential } from '@line-crm/db';
import type { AccountEmailReplyTarget, AccountEmailThreadDetail } from '@line-crm/shared';
import { logger } from '@line-crm/shared/server';
import { ImapInbox } from './imap.js';
import { StoreMailError } from './mail-socket.js';
import { composeMail, sendMail, type SmtpLogin } from './smtp.js';

const DAILY_REPLY_LIMIT = 200;
export const DAILY_LIMIT_TEXT = `今日はこのお店から${DAILY_REPLY_LIMIT}通送りました。明日からまた送れます。`;
const SENDING_MS = 2 * 60_000;
const NO_REPLY = /^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer-daemon|postmaster|bounces?)(?:[+._-][^@]*)?@/i;

type Bindings = { DB: D1Database; LINE_CREDENTIAL_ENCRYPTION_KEY?: string };
export type ReplyRow = { mailbox: string; account_name: string; customer_email: string; sender_email: string | null; login: number; failed_at: string | null };

export const REPLY_COLUMNS = `c.mailbox,(SELECT name FROM line_accounts WHERE id=c.account_id) AS account_name,t.customer_email,t.sender_email,
  EXISTS(SELECT 1 FROM account_email_logins l WHERE l.connection_id=c.id) AS login,(SELECT failed_at FROM account_email_logins l WHERE l.connection_id=c.id) AS failed_at`;

/** 返信できるか。できない時は、画面に出す理由。 */
export function replyState(row: ReplyRow): Pick<AccountEmailThreadDetail, 'canReply' | 'reply' | 'replyBlocked'> {
  const blocked = !row.login ? 'forward' : row.failed_at ? 'login_failed' : NO_REPLY.test(row.customer_email) || row.customer_email === row.mailbox ? 'no_reply' : null;
  const reply: AccountEmailReplyTarget = { recipientEmail: row.customer_email, senderEmail: row.mailbox, fromName: row.account_name, differsFromSender: row.sender_email !== null };
  return blocked ? { canReply: false, reply: null, replyBlocked: blocked } : { canReply: true, reply, replyBlocked: null };
}

type Target = ReplyRow & { thread_id: string; connection_id: string; account_id: string; subject: string; provider: string; imap_host: string; smtp_host: string; smtp_port: 465 | 587; password_encrypted: string; login_version: string };
export type ReplyResult = { status: 'sent' | 'unknown'; messageId: string } | 'not_found' | 'blocked' | 'daily_limit' | 'login_failed' | 'not_sent' | 'sending';

const today = (now: Date): string => {
  const day = new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
  return new Date(`${day}T00:00:00+09:00`).toISOString();
};

/** 返信を1通送る。同じ印の返信は、押し直しても1通だけ送る。 */
export async function sendStoreReply(env: Bindings, input: { accountId: string; threadId: string; requestId: string; text: string; staff: { id: string; name: string } }, later: (work: Promise<unknown>) => void): Promise<ReplyResult> {
  const db = env.DB;
  const target = await db.prepare(`SELECT t.id AS thread_id,c.id AS connection_id,c.account_id,t.subject,l.provider,l.imap_host,l.smtp_host,l.smtp_port,l.password_encrypted,l.updated_at AS login_version,${REPLY_COLUMNS}
    FROM account_email_threads t JOIN account_email_connections c ON c.id=t.connection_id LEFT JOIN account_email_logins l ON l.connection_id=c.id
    WHERE c.account_id=? AND c.status='connected' AND t.id=?`).bind(input.accountId, input.threadId).first<Target>();
  if (!target) return 'not_found';
  if (!replyState(target).canReply) return 'blocked';
  const now = new Date();
  const key = `reply:${input.requestId}`;
  const id = crypto.randomUUID();
  const messageId = `<${crypto.randomUUID()}@${target.mailbox.split('@')[1]}>`;
  const latest = await db.prepare(`SELECT message_id,reference_ids,subject FROM account_email_messages WHERE thread_id=? AND direction='incoming' ORDER BY created_at DESC,id DESC LIMIT 1`)
    .bind(target.thread_id).first<{ message_id: string | null; reference_ids: string | null; subject: string }>();
  const plain = (latest?.subject ?? target.subject).replace(/^(?:\s*re\s*[:：]\s*)+/i, '');
  const subject = `Re: ${plain}`;
  // 数の上限・印の重なり・つながりが続いている事は、送る前の1回の書き込みで確かめる。
  const reserved = await db.prepare(`INSERT INTO account_email_messages(id,thread_id,dedup_key,subject,body_text,created_at,direction,message_id,send_status,sent_by_staff_id,sent_by_staff_name)
    SELECT ?1,?2,?3,?4,?5,max(?6,coalesce((SELECT strftime('%Y-%m-%dT%H:%M:%fZ',max(created_at),'+0.001 seconds') FROM account_email_messages WHERE thread_id=?2),'')),'outgoing',?7,'sending',?8,?9
    WHERE (SELECT COUNT(*) FROM account_email_messages m JOIN account_email_threads t ON t.id=m.thread_id JOIN account_email_connections c ON c.id=t.connection_id
      WHERE c.account_id=?10 AND m.direction='outgoing' AND m.created_at>=?11)<?12 AND EXISTS(SELECT 1 FROM account_email_connections c JOIN account_email_logins l ON l.connection_id=c.id WHERE c.status='connected' AND c.id=?13 AND l.updated_at=?14)
    ON CONFLICT(thread_id,dedup_key) DO NOTHING`)
    .bind(id, target.thread_id, key, subject, input.text, now.toISOString(), messageId, input.staff.id, input.staff.name, input.accountId, today(now), DAILY_REPLY_LIMIT, target.connection_id, target.login_version).run();
  if (!reserved.meta.changes) {
    const before = await db.prepare(`SELECT id,send_status,created_at FROM account_email_messages WHERE thread_id=? AND dedup_key=?`).bind(target.thread_id, key).first<{ id: string; send_status: string; created_at: string }>();
    if (before?.send_status === 'sending' && Date.parse(before.created_at) > now.getTime() - SENDING_MS) return 'sending';
    if (before) return { status: before.send_status === 'sent' ? 'sent' : 'unknown', messageId: before.id };
    return await db.prepare(`SELECT 1 FROM account_email_connections c JOIN account_email_logins l ON l.connection_id=c.id WHERE c.status='connected' AND c.id=? AND l.updated_at=?`).bind(target.connection_id, target.login_version).first() ? 'daily_limit' : 'blocked';
  }
  const mail = { from: target.mailbox, fromName: target.account_name, to: target.customer_email, subject, text: input.text, messageId, inReplyTo: latest?.message_id ?? null, references: latest?.reference_ids ?? null, date: now };
  const raw = composeMail(mail);
  let status: 'sent' | 'unknown';
  let login: SmtpLogin;
  try {
    login = { host: target.smtp_host, port: target.smtp_port, user: target.mailbox, password: await decryptCredential(target.password_encrypted, env.LINE_CREDENTIAL_ENCRYPTION_KEY) };
    status = await sendMail(login, mail, raw);
  } catch (error) {
    // 送っていないと分かっているので、控えも残さない。
    await db.prepare(`DELETE FROM account_email_messages WHERE id=? AND send_status='sending'`).bind(id).run();
    return error instanceof StoreMailError && error.kind === 'refused' ? 'login_failed' : 'not_sent';
  }
  await db.batch([
    db.prepare(`UPDATE account_email_messages SET send_status=? WHERE id=?`).bind(status, id),
    db.prepare(`UPDATE account_email_threads SET revision=revision+1,last_message_at=MAX(last_message_at,(SELECT created_at FROM account_email_messages WHERE id=?1)),
      status=CASE WHEN ?3<>'sent' OR EXISTS(SELECT 1 FROM account_email_messages n WHERE n.thread_id=?2 AND n.direction='incoming' AND n.created_at>(SELECT created_at FROM account_email_messages WHERE id=?1)) THEN status ELSE 'in_progress' END WHERE id=?2`).bind(id, target.thread_id, status),
  ]);
  // Gmail は送った物を自分で「送信済み」に残す。
  if (status === 'sent' && target.provider !== 'gmail') later(keepSent(target, login.password, raw));
  return { status, messageId: id };
}

async function keepSent(target: Pick<Target, 'imap_host' | 'mailbox'>, password: string, raw: string): Promise<void> {
  let inbox: ImapInbox | null = null;
  try {
    inbox = await ImapInbox.open(target.imap_host);
    await inbox.login(target.mailbox, password);
    await inbox.keepSent(raw);
  } catch { logger.warn('store_mail_keep_sent_failed'); }
  finally { await inbox?.close(); }
}

/** 送っている途中の控えは、しばらくは会話に出さない。返事を受け取れないまま残った物は「届いたか不明」にする。 */
export const visibleMessage = (alias: string): string => `(${alias}.send_status IS NOT 'sending' OR ${alias}.created_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now','-${SENDING_MS / 1000} seconds'))`;
