import type { AccountEmailLoginInput, AccountEmailProvider } from '@line-crm/shared';
import { encryptCredential } from '@line-crm/db';
import { accountEmailPrefix } from './address.js';
import { findMailHosts, publicMailHost } from './hosts.js';
import { ImapInbox, type MailboxState } from './imap.js';
import { StoreMailError } from './mail-socket.js';
import { checkSmtp } from './smtp.js';
import { adoptConversations } from './store.js';

export type LoginFailure = 'LOGIN_REFUSED' | 'SERVER_UNKNOWN' | 'SEND_REFUSED' | 'GOOGLE_HOSTED' | 'MICROSOFT_HOSTED';
type Verified = { imapHost: string; smtpHost: string; smtpPort: 465 | 587; state: MailboxState };

/** 受信の口は、名前の候補を同時に試す。パスワードは、つながった最初の1つにだけ送る。 */
async function openFirst(hosts: string[]): Promise<{ inbox: ImapInbox; host: string } | null> {
  const attempts = await Promise.allSettled(hosts.map((host) => ImapInbox.open(host, 7_000)));
  const found = attempts.findIndex((attempt) => attempt.status === 'fulfilled');
  await Promise.all(attempts.map((attempt, index) => index !== found && attempt.status === 'fulfilled' ? attempt.value.close() : undefined));
  const attempt = attempts[found];
  return attempt?.status === 'fulfilled' ? { inbox: attempt.value, host: hosts[found]! } : null;
}

/** 受信と送信の両方に入れることを確かめる。どちらかがだめなら、理由だけを返す。 */
export async function verifyStoreLogin(input: AccountEmailLoginInput): Promise<Verified | LoginFailure> {
  const given = input.imapHost && input.smtpHost ? { imap: [input.imapHost], smtp: input.smtpHost } : null;
  const hosts = given ?? await findMailHosts(input.provider, input.address);
  if (hosts === 'google') return 'GOOGLE_HOSTED';
  if (hosts === 'microsoft') return 'MICROSOFT_HOSTED';
  const opened = await openFirst(hosts.imap);
  if (!opened) return 'SERVER_UNKNOWN';
  let state: MailboxState;
  try {
    await opened.inbox.login(input.address, input.password);
    state = await opened.inbox.openInbox();
  } catch (error) {
    return error instanceof StoreMailError && error.kind === 'refused' ? 'LOGIN_REFUSED' : 'SERVER_UNKNOWN';
  } finally { await opened.inbox.close(); }
  const smtpHost = hosts.smtp ?? opened.host.replace(/^imap\./, 'smtp.');
  try {
    return { imapHost: opened.host, smtpHost, smtpPort: await checkSmtp(smtpHost, input.address, input.password), state };
  } catch { return 'SEND_REFUSED'; }
}

/** 入力の形を整える。通せない時は、直す所を文で返す。 */
export function readLoginInput(raw: { provider?: string; address?: string; password?: string; imapHost?: string; smtpHost?: string }): AccountEmailLoginInput | string {
  const provider = raw.provider as AccountEmailProvider;
  if (!['gmail', 'domain', 'yahoo'].includes(provider)) return 'お使いのメールを選んでください';
  const address = raw.address?.trim().toLowerCase() ?? '';
  if (address.length > 254 || !/^[a-z0-9._%+-]+@(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(address)) return 'お店のメールアドレスを確認してください';
  // Gmail は16文字を4つに区切って見せるので、間の空きは取る。
  const password = provider === 'gmail' ? (raw.password ?? '').replace(/\s/g, '') : raw.password ?? '';
  if (!password || password.length > 256) return 'パスワードを確認してください';
  if (raw.imapHost === undefined && raw.smtpHost === undefined) return { provider, address, password };
  const imapHost = publicMailHost(raw.imapHost ?? '');
  const smtpHost = publicMailHost(raw.smtpHost ?? '');
  if (!imapHost || !smtpHost) return 'サーバー名を確認してください';
  return { provider, address, password, imapHost, smtpHost };
}

/**
 * 確かめた接続を保存する。つながっている店では同じ接続のまま入れ替えるので、これまでの会話が続く。
 * 前に自分で解除した同じアドレスなら、これまでの会話を引き継ぐ。
 */
export async function saveStoreLogin(db: D1Database, accountId: string, input: AccountEmailLoginInput, verified: Verified, secret: string | undefined): Promise<'saved' | 'changed'> {
  const current = await db.prepare(`SELECT id,mailbox,status FROM account_email_connections WHERE account_id=? AND status<>'revoked'`)
    .bind(accountId).first<{ id: string; mailbox: string; status: string }>();
  // 転送の途中（まだつながっていない）で止まっている店は、別のアドレスでもつなぎ直せる。つながっている店のアドレスは変えない。
  if (current?.status === 'connected' && current.mailbox !== input.address) return 'changed';
  const reuse = current?.mailbox === input.address ? current : null;
  const id = reuse?.id ?? crypto.randomUUID();
  const now = new Date();
  const password = await encryptCredential(input.password, secret);
  const connection = reuse
    ? db.prepare(`UPDATE account_email_connections SET status='connected',challenge_hash=NULL,forwarding_confirmation=NULL,automated_at=NULL,checked_at=? WHERE id=? AND status=?`)
      .bind(now.toISOString(), id, reuse.status)
    : db.prepare(`INSERT INTO account_email_connections(id,account_id,address,mailbox,status,checked_at,created_at) SELECT ?,?,?,?,'connected',?,?
        WHERE NOT EXISTS (SELECT 1 FROM account_email_connections WHERE account_id=? AND status<>'revoked')`)
      // 転送では受け取らない接続なので、メールが届かない形の印だけを入れる。
      .bind(id, accountId, `login:${accountEmailPrefix}${id}`, input.address, now.toISOString(), now.toISOString(), accountId);
  const results = await db.batch([
    db.prepare(`UPDATE account_email_connections SET status='revoked',restorable=1 WHERE account_id=? AND id<>? AND status IN ('setup','pending')`).bind(accountId, id),
    connection,
    ...adoptConversations(db, accountId, id, input.address),
    db.prepare(`INSERT INTO account_email_logins(connection_id,provider,imap_host,smtp_host,smtp_port,password_encrypted,uid_validity,last_uid,polled_at,updated_at)
      SELECT id,?,?,?,?,?,?,?,?,? FROM account_email_connections WHERE id=? AND account_id=? AND status='connected'
      ON CONFLICT(connection_id) DO UPDATE SET provider=excluded.provider,imap_host=excluded.imap_host,smtp_host=excluded.smtp_host,smtp_port=excluded.smtp_port,
        password_encrypted=excluded.password_encrypted,refused_count=0,failed_at=NULL,updated_at=excluded.updated_at,
        last_uid=CASE WHEN uid_validity=excluded.uid_validity THEN last_uid ELSE excluded.last_uid END,uid_validity=excluded.uid_validity,polled_at=0`)
      .bind(input.provider, verified.imapHost, verified.smtpHost, verified.smtpPort, password, verified.state.uidValidity, verified.state.uidNext - 1, 0, now.toISOString(), id, accountId),
  ]);
  return results.at(-1)?.meta.changes ? 'saved' : 'changed';
}
