import {
  beginInquiryReply, finishInquiryReply, formatTicketNo, getInquiryMessage, listInquiryMessages, retryInquiryReply,
  type InquiryMessage, type InquiryRow, type SupportStage,
} from '@line-crm/db';
import { getReplySignature } from '@line-crm/db/src/ops-support-templates.js';
import { logger } from '@line-crm/shared/server';
import type { Env } from '../../worker-env.js';
import { inquiryReplyMail, signatureName } from '../../services/musubo-inquiry-mail.js';
import { sendToLead } from './outgoing.js';

async function deliver(env: Env['Bindings'], inquiry: InquiryRow, message: InquiryMessage): Promise<boolean> {
  const before = (await listInquiryMessages(env.DB, inquiry.id)).filter((item) => item.author_kind === 'lead' && item.created_at <= message.created_at).at(-1);
  const quoted = before ? { at: before.created_at, body: before.body } : inquiry.body ? { at: inquiry.created_at, body: inquiry.body } : null;
  let sent: string | null = null;
  try {
    const signature = (await getReplySignature(env.DB)).text.split('{担当者名}').join(signatureName(message.author_name ?? '')).trim();
    sent = await sendToLead(env, inquiry, inquiryReplyMail({
      label: formatTicketNo(inquiry.ticket_no), company: inquiry.company, name: inquiry.name || 'お客さま',
      subject: inquiry.subject.replace(/^(?:re\s*:\s*)+/i, ''), body: message.body, quoted, signed: Boolean(signature) && message.body.trimEnd().endsWith(signature),
    }), false);
  } catch {
    logger.warn('ops_inquiries.reply_mail_failed');
  }
  await finishInquiryReply(env.DB, message, sent);
  return sent !== null;
}

type Staff = { id: string; name: string };

/** 返信を送る。同じ番号の返信は1回だけ送る。いま別の返信を送っている最中なら null。 */
export async function replyToInquiry(env: Env['Bindings'], inquiry: InquiryRow, staff: Staff, input: { id: string; body: string; nextStage: SupportStage }): Promise<{ message: InquiryMessage; sent: boolean } | null> {
  const message = await beginInquiryReply(env.DB, { inquiryId: inquiry.id, staffId: staff.id, staffName: staff.name, ...input });
  if (message) return { message, sent: await deliver(env, inquiry, message) };
  // 通信が切れて送信が重なる時は、1回目の結果をそのまま返す。
  const before = await getInquiryMessage(env.DB, inquiry.id, input.id);
  return before && before.body === input.body && before.delivery !== 'sending' ? { message: before, sent: before.delivery === 'sent' } : null;
}

/** 送れなかった返信を、同じ文でもう一度送る。送れない返信でなければ null。 */
export async function resendInquiryReply(env: Env['Bindings'], inquiry: InquiryRow, messageId: string): Promise<{ sent: boolean } | null> {
  const message = await retryInquiryReply(env.DB, inquiry.id, messageId);
  return message ? { sent: await deliver(env, inquiry, message) } : null;
}
