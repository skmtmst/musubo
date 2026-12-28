import { bumpAuthThrottle, clearAuthThrottle, decryptCredential } from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import { validateAccountEmailAttachment } from '../../services/account-email-attachments.js';
import { ImapInbox } from './imap.js';
import { StoreMailError } from './mail-socket.js';
import { parseStoreMail } from './mail-text.js';
import { hashMail, mailCustomer } from './store.js';

const TOTAL_MS = 30_000;
const MAX_MAIL_BYTES = 10 * 1024 * 1024;
const DAY_MS = 86_400_000;

type Bindings = { DB: D1Database; LINE_CREDENTIAL_ENCRYPTION_KEY?: string };
type Wanted = {
  filename: string; content_type: string; size: number; turn: number; message_id: string | null; dedup_key: string; created_at: string;
  customer_email: string; sender_email: string | null; connection_id: string; mailbox: string; imap_host: string | null; password_encrypted: string | null; failed_at: string | null;
};
export type StoreMailFile = { filename: string; contentType: string; content: ArrayBuffer };
export type FileFailure = 'not_found' | 'gone' | 'login_failed' | 'unsafe' | 'unavailable';

/** 同じ名前・種類・大きさの添付が並ぶ時は、その中の何番目かで選ぶ。 */
const WANTED = `SELECT a.filename,a.content_type,a.size,m.message_id,m.dedup_key,m.created_at,t.customer_email,t.sender_email,
  c.id AS connection_id,c.mailbox,l.imap_host,l.password_encrypted,l.failed_at,
  (SELECT COUNT(*) FROM account_email_attachments s WHERE s.message_id=a.message_id AND s.filename=a.filename AND s.content_type=a.content_type AND s.size=a.size AND s.rowid<a.rowid) AS turn
  FROM account_email_attachments a JOIN account_email_messages m ON m.id=a.message_id JOIN account_email_threads t ON t.id=m.thread_id
  JOIN account_email_connections c ON c.id=t.connection_id LEFT JOIN account_email_logins l ON l.connection_id=c.id
  WHERE c.account_id=? AND c.status='connected' AND a.id=?`;

const joined = (...parts: Uint8Array[]): ArrayBuffer => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.byteLength; }
  return out.buffer;
};

/** 1つのフォルダの中から、同じ1通だと確かめられた物だけを返す。 */
async function sameMails(inbox: ImapInbox, want: Wanted): Promise<number[]> {
  const found: number[] = [];
  if (want.message_id) {
    for (const uid of (await inbox.uidsWithMessageId(want.message_id)).slice(0, 10)) {
      const head = await inbox.identity(uid);
      const mail = head && await parseStoreMail(joined(head)).catch(() => null);
      if (mail?.messageId && await hashMail(mail.messageId.trim()) === want.dedup_key && mailCustomer(mail, want.mailbox)?.address === want.customer_email) found.push(uid);
    }
    return found;
  }
  // 番号の無いメールは、取り込んだ時の中身全体の印とくらべる。
  const day = Date.parse(want.created_at);
  for (const uid of (await inbox.uidsFrom(want.sender_email ?? want.customer_email, new Date(day - 3 * DAY_MS), new Date(day + 2 * DAY_MS))).slice(-20)) {
    const size = await inbox.size(uid);
    if (size === null || size > MAX_MAIL_BYTES || size < want.size) continue;
    const raw = await inbox.fetch(uid, 'whole');
    if (raw && await hashMail(joined(raw)) === want.dedup_key) found.push(uid);
  }
  return found;
}

/** 添付の部分だけを読み、取り込んだ時と同じ読み方で戻して、名前・種類・大きさをくらべる。 */
async function readFile(inbox: ImapInbox, uid: number, want: Wanted): Promise<ArrayBuffer | null> {
  let turn = want.turn;
  for (const part of await inbox.parts(uid)) {
    // 文字にして送る分だけ、元より大きくなる。明らかに違う大きさの部分は読まない。
    if (part.octets < want.size || part.octets > want.size * 3.2 + 1024 || part.octets > MAX_MAIL_BYTES) continue;
    const [head, body] = await inbox.part(uid, part);
    if (!body) continue;
    const mail = await parseStoreMail(joined(head, body)).catch(() => null);
    const file = mail?.attachments[0];
    if (!file || !(file.content instanceof ArrayBuffer) || file.content.byteLength !== want.size
      || (file.filename || 'attachment').slice(0, 240) !== want.filename || file.mimeType !== want.content_type) continue;
    if (turn > 0) { turn -= 1; continue; }
    return file.content;
  }
  return null;
}

async function search(inbox: ImapInbox, want: Wanted): Promise<ArrayBuffer | 'gone'> {
  for (const folder of ['INBOX', ...await inbox.otherFolders()]) {
    if (!await inbox.openFolder(folder)) continue;
    let content: ArrayBuffer | null = null;
    for (const uid of await sameMails(inbox, want)) {
      const next = await readFile(inbox, uid, want);
      if (!next) continue;
      // 同じ印のメールが2通あって中身が違う時は、どちらか決められないので渡さない。
      if (content && await hashMail(content) !== await hashMail(next)) return 'gone';
      content = next;
    }
    if (content) return content;
  }
  return 'gone';
}

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/** 1つの店で同時に取り寄せるのは1件。前の人が終わるまで待つ。 */
async function inTurn(db: D1Database, connectionId: string, until: number, signal?: AbortSignal): Promise<(() => Promise<void>) | null> {
  const key = `sensitive:store-mail-fetch:${connectionId}`;
  while (Date.now() < until && !signal?.aborted) {
    if (await bumpAuthThrottle(db, key, TOTAL_MS + 5_000) === 1) return () => clearAuthThrottle(db, key);
    await pause(1_000);
  }
  return null;
}

/** 添付の中身を、お店のメールから取り寄せる。musubo には残さない。 */
export async function fetchStoreFile(env: Bindings, accountId: string, attachmentId: string, signal?: AbortSignal): Promise<StoreMailFile | FileFailure> {
  const want = await env.DB.prepare(WANTED).bind(accountId, attachmentId).first<Wanted>();
  if (!want) return 'not_found';
  if (!want.imap_host || !want.password_encrypted) return 'gone';
  if (want.failed_at) return 'login_failed';
  const release = await inTurn(env.DB, want.connection_id, Date.now() + TOTAL_MS, signal);
  if (!release) return 'unavailable';
  let inbox: ImapInbox | null = null;
  let over = false;
  const stop = () => { over = true; inbox?.drop(); };
  const timer = setTimeout(stop, TOTAL_MS);
  signal?.addEventListener('abort', stop);
  try {
    const password = await decryptCredential(want.password_encrypted, env.LINE_CREDENTIAL_ENCRYPTION_KEY);
    inbox = await ImapInbox.open(want.imap_host);
    if (over) throw new StoreMailError('unreachable');
    try { await inbox.login(want.mailbox, password); }
    catch (error) { if (error instanceof StoreMailError && error.kind === 'refused') return 'login_failed'; throw error; }
    const content = await search(inbox, want);
    if (content === 'gone') return 'gone';
    try { validateAccountEmailAttachment({ filename: want.filename, mimeType: want.content_type, content }); } catch { return 'unsafe'; }
    return { filename: want.filename, contentType: want.content_type, content };
  } catch {
    logger.warn('store_mail_file_fetch_failed');
    return 'unavailable';
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    inbox?.drop();
    await release();
  }
}
