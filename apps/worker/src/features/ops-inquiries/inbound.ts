import { addInquiryLeadMessage, bumpAuthThrottle, createInquiry, findInquiryForMail, hasInquiryMail, inquirySenderHistory } from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import type { Env } from '../../worker-env.js';
import { sha256Hex } from '../../middleware/auth/credentials/auth.js';
import { hashMail, mailText, parseStoreMail } from '../store-mail/index.js';
import { acceptedFiles, storeFiles } from './files.js';
import { inquiryAddress, notifyOperators, sendReceived } from './outgoing.js';
import { EMAIL_SHAPE, isSenderAuthenticated, mailSpamReason, sameTextKey, threadTokens, ticketNoInSubject, withoutQuote } from './rules.js';

const MAX_BYTES = 10 * 1024 * 1024;
const BODY_MAX = 10_000;
const NEW_PER_DAY = 5;
const DAY_MS = 24 * 60 * 60_000;

export const isInquiryRecipient = (to: string, env: Env['Bindings']): boolean => inquiryAddress(env) === to.trim().toLowerCase();

/** 専用アドレスに届いたメールを、続きか新しいお問い合わせとして入れる。 */
export async function receiveInquiryMail(message: ForwardableEmailMessage, env: Env['Bindings']): Promise<void> {
  if (message.rawSize > MAX_BYTES) return message.setReject('メールは添付を含めて10MBまで受け取れます');
  const raw = await new Response(message.raw).arrayBuffer();
  const mail = await parseStoreMail(raw);
  const sender = mail.from?.address?.trim().toLowerCase() ?? '';
  if (!EMAIL_SHAPE.test(sender) || sender.length > 254) return message.setReject('送信元を確認できません');
  const header = (name: string) => mail.headers.find((item) => item.key.toLowerCase() === name)?.value.trim().toLowerCase() ?? '';
  const auto = header('auto-submitted').split(';')[0].trim();
  // 自動の返事に返事をすると、機械どうしで送り合いになる。届かなかった知らせも、お問い合わせにはしない。
  if ((auto && auto !== 'no') || /^(?:mailer-daemon|postmaster)@/.test(sender) || sender === inquiryAddress(env)) {
    logger.log('ops_inquiries.automatic_mail_skipped');
    return;
  }
  const messageId = mail.messageId?.trim().slice(0, 500) || `<${await hashMail(raw)}@received>`;
  if (await hasInquiryMail(env.DB, messageId)) return;

  const authenticated = isSenderAuthenticated(mail.headers, sender);
  const subject = (mail.subject || '（件名なし）').replace(/\s+/g, ' ').trim().slice(0, 200);
  const name = (mail.from?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const full = mailText(mail).slice(0, BODY_MAX * 2);
  const { files, dropped } = acceptedFiles(mail.attachments);

  // 本物と確かめられた差出人だけを、前のやり取りに入れる。
  const existing = authenticated
    ? await findInquiryForMail(env.DB, { tokens: threadTokens(`${mail.references ?? ''} ${mail.inReplyTo ?? ''}`), ticketNo: ticketNoInSubject(subject), email: sender })
    : null;
  if (existing) {
    const body = withoutQuote(full).slice(0, BODY_MAX) || '（本文はありません）';
    const id = await addInquiryLeadMessage(env.DB, {
      inquiryId: existing.id, body, messageId, droppedAttachments: dropped,
      authorName: sender === existing.email ? existing.name : `${name || sender}（${sender}）`,
    });
    if (!id) return;
    await storeFiles(env, existing.id, id, files);
    await notifyOperators(env, existing, { body, followUp: true });
    return;
  }

  const body = full.trim().slice(0, BODY_MAX);
  const bodyHash = await sha256Hex(sameTextKey(body));
  const history = await inquirySenderHistory(env.DB, sender, bodyHash);
  const many = await bumpAuthThrottle(env.DB, `inquiry:new-mail:${await sha256Hex(sender)}`, DAY_MS) > NEW_PER_DAY;
  const inquiry = await createInquiry(env.DB, {
    requestId: null, channel: 'email', company: '', name, email: sender, topic: 'メール', subject, body, bodyHash, source: null, messageId,
    droppedAttachments: dropped,
    spamReason: mailSpamReason({ authenticated, body }, history) ?? (many ? '1日に6通以上届いている' : null),
  });
  if (!inquiry) return;
  await storeFiles(env, inquiry.id, null, files);
  await sendReceived(env, inquiry);
  await notifyOperators(env, inquiry, { body: body || '（本文はありません）', followUp: false });
}
