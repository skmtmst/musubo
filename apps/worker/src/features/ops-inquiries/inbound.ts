import { addInquiryLeadMessage, bumpAuthThrottle, createInquiry, findInquiryForMail, hasInquiryMail, inquirySenderHistory, newInquiryId } from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import type { Env } from '../../worker-env.js';
import { sha256Hex } from '../../middleware/auth/credentials/auth.js';
import { hashMail, mailText, parseStoreMail } from '../store-mail/index.js';
import { acceptedFiles, storeFiles } from './files.js';
import { inquiryAddress, notifyOperators, sendReceived } from './outgoing.js';
import { EMAIL_SHAPE, mailSpamReason, safeMessageId, sameTextKey, threadTokens, ticketNoInSubject, withoutQuote } from './rules.js';
import { checkSender } from './sender.js';

const MAX_BYTES = 10 * 1024 * 1024;
const BODY_MAX = 10_000;
const NEW_PER_DAY = 5;
const ANY_PER_DAY = 40;
/** 差出人を変えながら届く偽物で、一覧と知らせが埋まらないようにする、未確認の全部の合計。 */
const UNVERIFIED_PER_DAY = 30;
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
  const trust = await checkSender(raw, sender, message.to.trim().toLowerCase());
  const authenticated = trust === 'genuine';
  // 相手の番号を使うのは、本物と確かめられた時だけ。偽物に先に使われて、本物が「取り込み済み」で消えるのを防ぐ。
  const messageId = (authenticated ? safeMessageId(mail.messageId) : null) ?? `raw:${await hashMail(raw)}`;
  if (await hasInquiryMail(env.DB, messageId)) return;
  const senderKey = await sha256Hex(sender);
  if (await bumpAuthThrottle(env.DB, `inquiry:any-mail:${senderKey}`, DAY_MS) > ANY_PER_DAY) return message.setReject('1日に受け取れる数を超えました');

  const subject = (mail.subject || '（件名なし）').replace(/\s+/g, ' ').trim().slice(0, 200);
  const name = (mail.from?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const full = mailText(mail).slice(0, BODY_MAX * 2);
  const { files, dropped } = acceptedFiles(mail.attachments);

  // 本物と確かめられた差出人だけを、前のやり取りに入れる。確かめられない時は、新しい1件にして、前の件への入口だけを付ける。
  const found = trust !== 'suspect'
    ? await findInquiryForMail(env.DB, { tokens: threadTokens(`${mail.references ?? ''} ${mail.inReplyTo ?? ''}`), ticketNo: ticketNoInSubject(subject), email: sender })
    : null;
  const existing = authenticated ? found : null;
  if (existing) {
    const body = withoutQuote(full).slice(0, BODY_MAX) || '（本文はありません）';
    const stored = await storeFiles(env.IMAGES, existing.id, files);
    const added = await addInquiryLeadMessage(env.DB, {
      inquiryId: existing.id, body, messageId, attachments: stored.attachments, droppedAttachments: dropped + stored.lost,
      senderVerified: sender === existing.email,
      authorName: sender === existing.email ? existing.name : `${name || sender}（${sender}）`,
    });
    if (added) await notifyOperators(env, existing, { body, followUp: true });
    return;
  }

  const body = full.trim().slice(0, BODY_MAX);
  const bodyHash = await sha256Hex(sameTextKey(body));
  const history = await inquirySenderHistory(env.DB, sender, bodyHash);
  const many = await bumpAuthThrottle(env.DB, `inquiry:new-mail:${senderKey}`, DAY_MS) > NEW_PER_DAY;
  const spamReason = mailSpamReason({ suspect: trust === 'suspect', body }, history) ?? (many ? '1日に6通以上届いている' : null);
  // ほかの理由で疑いに入る物は数えない。1人の迷惑メールで、ほかの人の枠を使い切らせない。
  const flood = trust === 'unverified' && !spamReason && await bumpAuthThrottle(env.DB, 'inquiry:unverified-mail', DAY_MS) > UNVERIFIED_PER_DAY;
  const id = newInquiryId();
  const stored = await storeFiles(env.IMAGES, id, many ? [] : files);
  const inquiry = await createInquiry(env.DB, {
    id, requestId: null, channel: 'email', company: '', name, email: sender, topic: 'メール', subject, body, bodyHash, source: null, messageId,
    attachments: stored.attachments, droppedAttachments: dropped + stored.lost + (many ? files.length : 0),
    spamReason: spamReason ?? (flood ? '差出人を確かめられないメールが、1日にたくさん届いている' : null),
    senderUnverified: trust === 'unverified', followsId: found?.email === sender ? found.id : null,
  });
  if (!inquiry) return;
  // ここから先で失敗しても、届いた物は一覧に残っている。
  await sendReceived(env, inquiry).catch(() => { logger.error('ops_inquiries.received_mail_record_failed'); });
  await notifyOperators(env, inquiry, { body: body || '（本文はありません）', followUp: false });
}
