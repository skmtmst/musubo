import { validateAccountEmailAttachment } from './account-email-attachments.js';
import PostalMime from 'postal-mime';
import type { Env } from '../worker-env.js';
import { hashMail, mailText, storeIncomingMail } from '../features/store-mail/index.js';

const maxRawBytes = 10 * 1024 * 1024;
export const verificationSubject = '【musubo】メール転送の受信確認';

export async function receiveAccountEmail(message: ForwardableEmailMessage, env: Env['Bindings']) {
  const db = env.DB;
  const address = message.to.trim().toLowerCase();
  if (address.split('@')[1] !== env.ACCOUNT_EMAIL_DOMAIN?.trim().toLowerCase() || !env.ACCOUNT_EMAIL_DOMAIN) {
    return message.setReject('受信用アドレスが無効です');
  }
  const connection = await db
    .prepare("SELECT c.id,c.status,c.mailbox FROM account_email_connections c JOIN line_accounts a ON a.id=c.account_id WHERE a.is_active=1 AND a.archived_at IS NULL AND c.address=? AND c.status <> 'revoked'")
    .bind(address)
    .first<{ id: string; status: string; mailbox: string }>();
  if (!connection) return message.setReject('受信用アドレスが無効です');
  if (message.rawSize > maxRawBytes) return message.setReject('メールは10 MiBまで受信できます');
  const reader = message.raw.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxRawBytes) {
        await reader.cancel();
        return message.setReject('メールは10 MiBまで受信できます');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const raw = bytes.buffer;
  const mail = await PostalMime.parse(raw, {
    attachmentEncoding: 'arraybuffer',
    maxNestingDepth: 20,
    maxHeadersSize: 256 * 1024,
  });
  const subject = (mail.subject || '(件名なし)').slice(0, 1000);
  const sender = mail.from?.address?.trim().toLowerCase();
  const body = mailText(mail);
  if (subject.includes(verificationSubject)) {
    const proof = body.match(/musubo-verify=([0-9a-f-]{36})\b/);
    if (proof)
      await db
        .prepare(
          `UPDATE account_email_connections SET status='connected',challenge_hash=NULL,forwarding_confirmation=NULL,checked_at=?,automated_at=NULL
       WHERE id=? AND status IN ('pending','connected') AND challenge_hash=? AND challenge_sent>=?`,
        )
        .bind(new Date().toISOString(), connection.id, await hashMail(proof[1]), Date.now() - 3600_000)
        .run();
    return;
  }
  const envelopeSender = message.from.trim().toLowerCase();
  const yahooIdentity = !!sender && /^(?:login|reg)-master@mail\.yahoo\.co\.jp$/i.test(sender);
  if (connection.status !== 'connected') {
    // Gmail sends its own setup code before forwarding is active. Never render email HTML or links.
    if (
      sender === envelopeSender &&
      (sender === 'forwarding-noreply@google.com' ||
        (yahooIdentity && subject.includes('連絡用メールアドレス') && subject.includes('確認コード')))
    ) {
      const code = body.match(/(?:confirmation code|確認コード)\s*[:：]?\s*(\d{5,12})/i)?.[1];
      const confirmation =
        code ?? (body+' '+(mail.html ?? '')).match(/https:\/\/mail-settings\.google\.com\/mail\/vf-[A-Za-z0-9_-]+/)?.[0];
      if (confirmation)
        await db
          .prepare(
            "UPDATE account_email_connections SET forwarding_confirmation=? WHERE id=? AND status IN ('setup','pending')",
          )
          .bind(confirmation, connection.id)
          .run();
      return;
    }
    return message.setReject('転送の受信確認が完了していません');
  }
  const auto = message.headers.get('auto-submitted')?.split(';')[0].trim().toLowerCase();
  if (yahooIdentity || sender === 'forwarding-noreply@google.com') return;
  if (auto && auto !== 'no' && auto !== 'auto-forwarded') {
    await db
      .prepare("UPDATE account_email_connections SET automated_at=? WHERE id=? AND status='connected'")
      .bind(Date.now(), connection.id)
      .run();
    return;
  }
  if (
    !sender ||
    !message.from ||
    message.from === '<>' ||
    sender.endsWith('@' + env.ACCOUNT_EMAIL_DOMAIN.trim().toLowerCase()) ||
    /^(mailer-daemon|postmaster)@/i.test(sender)
  )
    return;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sender)) return message.setReject('送信元を確認できません');
  if (
    mail.attachments.length > 16 ||
    mail.attachments.some(
      (file) => !(file.content instanceof ArrayBuffer) || file.content.byteLength > maxRawBytes,
    )
  ) {
    return message.setReject('メール全体は10 MiBまで、添付は16件までです');
  }
  try {
    for (const file of mail.attachments) validateAccountEmailAttachment(file);
  } catch { return message.setReject('安全に扱えない形式の添付が含まれています'); }
  const key = await hashMail(mail.messageId?.trim() || raw);
  const stored = await storeIncomingMail(db, {
    connectionId: connection.id, mailbox: connection.mailbox, mail, key,
    attachments: mail.attachments.map((file) => ({ filename: file.filename || 'attachment', mimeType: file.mimeType, size: (file.content as ArrayBuffer).byteLength })),
  });
  if (stored === 'no_sender') message.setReject('送信元を確認できません');
}
