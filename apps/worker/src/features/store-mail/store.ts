import type { Email } from 'postal-mime';

const CHUNK_BYTES = 256 * 1024;
const ADDRESS = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

export async function hashMail(value: string | ArrayBuffer): Promise<string> {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** 文字だけを取り出す。HTML はそのまま画面に出さない。 */
export function mailText(mail: Pick<Email, 'text' | 'html'>): string {
  return (mail.text || (mail.html ?? '')
    .replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/&amp;/gi, '&')
    .replace(/\n{3,}/g, '\n\n').trim()).slice(0, 200_000);
}

type Mailbox = { address: string; name: string | null };
function first(value: Email['from'] | Email['replyTo']): Mailbox | null {
  const row = Array.isArray(value) ? value[0] : value;
  const address = row && 'address' in row ? row.address?.trim().toLowerCase() : undefined;
  return address && address.length <= 254 && ADDRESS.test(address) ? { address, name: row?.name?.trim() || null } : null;
}

/**
 * だれとの会話にするか。返信先（Reply-To）が書いてあれば、その人を相手にする。
 * ホームページの問い合わせは差出人がお店やサーバーなので、差出人で分けると別のお客さまが混ざる。
 */
export function mailCustomer(mail: Pick<Email, 'from' | 'replyTo'>, shopMailbox: string): (Mailbox & { sender: string | null }) | null {
  const sender = first(mail.from);
  const replyTo = first(mail.replyTo);
  if (replyTo && replyTo.address !== sender?.address && replyTo.address !== shopMailbox) {
    return { address: replyTo.address, name: replyTo.name ?? sender?.name ?? null, sender: sender?.address ?? null };
  }
  return sender && { ...sender, sender: null };
}

/**
 * 自分で解除した店が同じアドレスでつなぎ直した時、これまでの会話を新しい接続へ移す。
 * 接続の番号は毎回新しくするので、前の画面に残った［解除］が、つなぎ直した接続を消すことはない。
 */
export function adoptConversations(db: D1Database, accountId: string, connectionId: string, mailbox: string): D1PreparedStatement[] {
  const previous = `SELECT id FROM account_email_connections WHERE account_id=? AND mailbox=? AND status='revoked' AND restorable=1 AND id<>? ORDER BY created_at DESC LIMIT 1`;
  return [
    db.prepare(`UPDATE account_email_threads SET connection_id=? WHERE connection_id=(${previous})
      AND EXISTS (SELECT 1 FROM account_email_connections WHERE id=? AND account_id=? AND status<>'revoked')`)
      .bind(connectionId, accountId, mailbox, connectionId, connectionId, accountId),
    db.prepare(`UPDATE account_email_connections SET restorable=0 WHERE id=(${previous})
      AND EXISTS (SELECT 1 FROM account_email_connections WHERE id=? AND account_id=? AND status<>'revoked')`)
      .bind(accountId, mailbox, connectionId, connectionId, accountId),
  ];
}

export type StoredAttachment = { filename: string; mimeType: string; content: ArrayBuffer };

/** 会話に1通足す。同じメールが転送とログインの両方から届いても、1通だけ残す。 */
export async function storeIncomingMail(db: D1Database, input: {
  connectionId: string; mailbox: string; mail: Email; key: string; body?: string; attachments: StoredAttachment[];
}): Promise<'stored' | 'no_sender'> {
  const customer = mailCustomer(input.mail, input.mailbox);
  if (!customer) return 'no_sender';
  const { connectionId, mail } = input;
  const subject = (mail.subject || '(件名なし)').slice(0, 1000);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(`INSERT INTO account_email_threads(id,connection_id,customer_email,customer_name,sender_email,subject,last_message_at)
      SELECT ?,id,?,?,?,?,? FROM account_email_connections WHERE id=? AND status='connected'
      ON CONFLICT(connection_id,customer_email) DO NOTHING`)
      .bind(crypto.randomUUID(), customer.address, customer.name, customer.sender, subject, now, connectionId),
    db.prepare(`INSERT INTO account_email_messages(id,thread_id,dedup_key,subject,body_text,created_at,message_id,reference_ids)
      SELECT ?,t.id,?,?,?,max(?,coalesce((SELECT strftime('%Y-%m-%dT%H:%M:%fZ',max(created_at),'+0.001 seconds') FROM account_email_messages WHERE thread_id=t.id),'')),?,?
      FROM account_email_threads t JOIN account_email_connections c ON c.id=t.connection_id
      WHERE c.id=? AND c.status='connected' AND t.customer_email=? ON CONFLICT(thread_id,dedup_key) DO NOTHING`)
      .bind(id, input.key, subject, input.body ?? mailText(mail), now, mail.messageId?.slice(0, 500) ?? null, mail.references?.slice(0, 4000) ?? null, connectionId, customer.address),
    db.prepare(`UPDATE account_email_threads SET sender_email=? WHERE id=(SELECT thread_id FROM account_email_messages WHERE id=?)`).bind(customer.sender, id),
    db.prepare(`INSERT INTO notifications(id,event_type,title,body,channel,status,line_account_id,category)
      SELECT m.id,'account_email_received','店舗メールを受信しました','受信箱のメールで確認できます。','dashboard','sent',c.account_id,'info'
      FROM account_email_messages m JOIN account_email_threads t ON t.id=m.thread_id JOIN account_email_connections c ON c.id=t.connection_id
      WHERE m.id=? AND c.id=? AND c.status='connected'`).bind(id, connectionId),
    ...input.attachments.flatMap((file) => {
      const fileId = crypto.randomUUID();
      const statements = [db.prepare(`INSERT INTO account_email_attachments(id,message_id,filename,content_type,size)
        SELECT ?,id,?,?,? FROM account_email_messages WHERE id=?`)
        .bind(fileId, file.filename.slice(0, 240), file.mimeType, file.content.byteLength, id)];
      for (let offset = 0; offset < file.content.byteLength; offset += CHUNK_BYTES) {
        statements.push(db.prepare(`INSERT INTO account_email_attachment_parts(attachment_id,part,content)
          SELECT id,?,? FROM account_email_attachments WHERE id=?`)
          .bind(offset / CHUNK_BYTES, new Uint8Array(file.content.slice(offset, offset + CHUNK_BYTES)), fileId));
      }
      return statements;
    }),
  ]);
  return 'stored';
}
