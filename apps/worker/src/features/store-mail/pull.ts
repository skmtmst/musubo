import type { Email } from 'postal-mime';
import { decryptCredential } from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import { validateAccountEmailAttachment } from '../../services/account-email-attachments.js';
import { ImapInbox } from './imap.js';
import { StoreMailError } from './mail-socket.js';
import { mailText, parseStoreMail } from './mail-text.js';
import { hashMail, storeIncomingMail, type StoredAttachment } from './store.js';

const INTERVAL_MS = 4 * 60_000;
const OPEN_INBOX_INTERVAL_MS = 60_000;
const MAX_MAILS = 25;
const MAX_MAIL_BYTES = 10 * 1024 * 1024;
const REFUSED_LIMIT = 3;
/** これより大きいメールは、メモリを使い切らないように、1通ずつ順番に読む。 */
const HEAVY_BYTES = 1024 * 1024;
const READ_LIMIT = 3;
type InTurn = <T>(work: () => Promise<T>) => Promise<T>;
function oneByOne(): InTurn {
  let tail: Promise<unknown> = Promise.resolve();
  return (work) => { const next = tail.then(work); tail = next.catch(() => undefined); return next; };
}

type Bindings = { DB: D1Database; LINE_CREDENTIAL_ENCRYPTION_KEY?: string };
type Row = { id: string; account_id: string; mailbox: string; imap_host: string; password_encrypted: string; uid_validity: string; last_uid: number; updated_at: string };

const DUE = `FROM account_email_logins l JOIN account_email_connections c ON c.id=l.connection_id JOIN line_accounts a ON a.id=c.account_id
  WHERE c.status='connected' AND l.failed_at IS NULL AND l.polled_at<=? AND a.is_active=1 AND a.archived_at IS NULL`;

/** 自動返信・配信エラー・musubo 自身の確認メールは、お客さまからの連絡ではない。 */
function isAutomatic(mail: Email): boolean {
  const auto = mail.headers.find((row) => row.key === 'auto-submitted')?.value.split(';')[0]!.trim().toLowerCase();
  const sender = mail.from && 'address' in mail.from ? mail.from.address ?? '' : '';
  return (!!auto && auto !== 'no' && auto !== 'auto-forwarded') || /^(?:mailer-daemon|postmaster)@/i.test(sender)
    || (mail.subject ?? '').includes('【musubo】メール転送の受信確認');
}

/** 安全に扱えない添付は取り込まず、本文にその事を書き足す。 */
function readable(mail: Email): { body: string; attachments: StoredAttachment[] } {
  const attachments: StoredAttachment[] = [];
  let left = mail.attachments.length > 16;
  for (const file of mail.attachments.slice(0, 16)) {
    try {
      validateAccountEmailAttachment(file);
      if (file.content instanceof ArrayBuffer) attachments.push({ filename: file.filename || 'attachment', mimeType: file.mimeType, size: file.content.byteLength });
    } catch { left = true; }
  }
  return { body: mailText(mail) + (left ? '\n\n（ここに出せない添付があります。お店のメールで見てください。）' : ''), attachments };
}

/** 1通を受信箱に入れる。入れられないメールは unreadable を返す。 */
async function takeIn(db: D1Database, inbox: ImapInbox, row: Row, uid: number, heavy: InTurn): Promise<'done' | 'unreadable'> {
  const size = await inbox.size(uid);
  if (size === null) return 'done';
  const large = size > MAX_MAIL_BYTES;
  const read = async (): Promise<'done' | 'unreadable'> => {
    const raw = await inbox.fetch(uid, large ? 'headers' : 'whole');
    if (!raw) return 'done';
    const bytes = raw.buffer as ArrayBuffer;
    const mail = await parseStoreMail(bytes).catch(() => null);
    if (!mail) return 'unreadable';
    if (isAutomatic(mail)) return 'done';
    const content = large ? { body: '（大きいメールのため、中身を取り込めませんでした。お店のメールで見てください。）', attachments: [] } : readable(mail);
    const stored = await storeIncomingMail(db, { connectionId: row.id, mailbox: row.mailbox, mail, key: await hashMail(mail.messageId?.trim() || bytes), ...content });
    return stored === 'no_sender' ? 'unreadable' : 'done';
  };
  return !large && size > HEAVY_BYTES ? heavy(read) : read();
}

/** 取り込めないメールがあった事を知らせる。中身はお店のメールに残っている。 */
const tellUnreadable = (db: D1Database, row: Row, uid: number) => db.prepare(`INSERT INTO notifications(id,event_type,title,body,channel,status,line_account_id,category)
  VALUES(?,'account_email_unreadable','取り込めないメールが1通ありました','お店のメールの受信トレイで見てください。','dashboard','sent',?,'error') ON CONFLICT(id) DO NOTHING`).bind(`mail:${row.id}:${row.uid_validity}:${uid}`, row.account_id).run();

async function pullOne(env: Bindings, row: Row, heavy: InTurn): Promise<void> {
  const db = env.DB;
  const password = await decryptCredential(row.password_encrypted, env.LINE_CREDENTIAL_ENCRYPTION_KEY);
  // 読んでいる間につなぎ直されたら、古い結果で書き換えない。
  const update = (set: string, ...values: Array<string | number>) => db.prepare(`UPDATE account_email_logins SET ${set} WHERE connection_id=? AND updated_at=?`).bind(...values, row.id, row.updated_at);
  let inbox: ImapInbox | null = null;
  try {
    inbox = await ImapInbox.open(row.imap_host);
    await inbox.login(row.mailbox, password);
    const state = await inbox.openInbox();
    let last = row.last_uid;
    // 受信トレイが作り直された時は番号が振り直されるので、いまの続きから読む。
    if (state.uidValidity !== row.uid_validity) last = state.uidNext - 1;
    await update('uid_validity=?,last_uid=?,refused_count=0', state.uidValidity, last).run();
    if (state.uidNext > last + 1) {
      for (const uid of (await inbox.uidsAfter(last)).slice(0, MAX_MAILS)) {
        // 読む前に回数を残す。途中で処理ごと落ちる1通があっても、くり返した後は飛ばして、後ろのメールを止めない。
        const tried = await update('reading_count=CASE WHEN reading_uid=? THEN reading_count+1 ELSE 1 END,reading_uid=?', uid, uid).run();
        if (!tried.meta.changes) return;
        const attempt = await db.prepare('SELECT reading_count AS n FROM account_email_logins WHERE connection_id=?').bind(row.id).first<{ n: number }>();
        if (!attempt) return;
        if (attempt.n > READ_LIMIT || await takeIn(db, inbox, row, uid, heavy) === 'unreadable') await tellUnreadable(db, row, uid);
        await update('last_uid=MAX(last_uid,?)', uid).run();
      }
    }
    await db.prepare(`UPDATE account_email_connections SET checked_at=? WHERE id=? AND status='connected'`).bind(new Date().toISOString(), row.id).run();
  } catch (error) {
    if (!(error instanceof StoreMailError) || error.kind !== 'refused') throw error;
    await loginRefused(db, row);
  } finally { await inbox?.close(); }
}

/** 一時的な断りもあるので、続けて断られた時だけ止めて、1回知らせる。 */
async function loginRefused(db: D1Database, row: Pick<Row, 'id' | 'account_id' | 'updated_at'>): Promise<void> {
  const now = new Date().toISOString();
  const stopped = await db.prepare(`UPDATE account_email_logins SET refused_count=refused_count+1,failed_at=CASE WHEN refused_count+1>=? THEN ? END
    WHERE connection_id=? AND updated_at=? AND failed_at IS NULL RETURNING failed_at`).bind(REFUSED_LIMIT, now, row.id, row.updated_at).first<{ failed_at: string | null }>();
  if (!stopped?.failed_at) return;
  await db.prepare(`INSERT INTO notifications(id,event_type,title,body,channel,status,line_account_id,category)
    VALUES(?,'account_email_login_failed','お店のメールに入れなくなりました','設定の「連携」から、新しいパスワードでつなぎ直してください。','dashboard','sent',?,'error')`)
    .bind(crypto.randomUUID(), row.account_id).run();
}

/** 読みに行く番が来た接続だけを読む。同時に呼ばれても、1つの接続は1回だけ読む。 */
async function pullDue(env: Bindings, now: number, interval: number, accountIds: string[] | null, limit: number): Promise<void> {
  const scope = accountIds ? ' AND c.account_id IN (SELECT value FROM json_each(?))' : '';
  const due = await env.DB.prepare(`UPDATE account_email_logins SET polled_at=? WHERE connection_id IN
      (SELECT l.connection_id ${DUE}${scope} ORDER BY l.polled_at LIMIT ?) AND polled_at<=? RETURNING connection_id`)
    .bind(now, now - interval, ...(accountIds ? [JSON.stringify(accountIds)] : []), limit, now - interval).all<{ connection_id: string }>();
  if (!due.results.length) return;
  const rows = await env.DB.prepare(`SELECT c.id,c.account_id,c.mailbox,l.imap_host,l.password_encrypted,l.uid_validity,l.last_uid,l.updated_at
    FROM account_email_logins l JOIN account_email_connections c ON c.id=l.connection_id WHERE l.connection_id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(due.results.map((row) => row.connection_id))).all<Row>();
  const queue = [...rows.results];
  const heavy = oneByOne();
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let row = queue.shift(); row; row = queue.shift()) {
      // つながらない店があっても、ほかの店は読む。
      try { await pullOne(env, row, heavy); } catch { logger.warn('store_mail_pull_failed'); }
    }
  }));
}

export const pullStoreMail = (env: Bindings, now = Date.now()): Promise<void> => pullDue(env, now, INTERVAL_MS, null, 40);
/** 受信箱を開いた時は、次の番を待たずに読みに行く。 */
export const pullOpenedStoreMail = (env: Bindings, accountIds: string[], now = Date.now()): Promise<void> => pullDue(env, now, OPEN_INBOX_INTERVAL_MS, accountIds.slice(0, 5), 5);
