import { logger } from '@line-crm/shared/server';
import { formatTicketNo, setInquiryReceivedMail, type InquiryRow } from '@line-crm/db';
import type { Env } from '../../worker-env.js';
import { inquiryReceivedMail } from '../../services/musubo-inquiry-mail.js';
import { supportOperatorMailHtml } from '../../services/musubo-notice-mails.js';
import { sendPlainMail } from '../../services/plain-mail.js';
import { safeMessageId, threadHeader } from './rules.js';

type Bindings = Env['Bindings'];

export const inquiryAddress = (env: Bindings): string | null => env.INQUIRY_EMAIL?.trim().toLowerCase() || null;

/** 受けるアドレスと送る口の両方がそろっている時だけ受け付ける。片方だけだと、受け付けても返事ができない。 */
export const inquiryReady = (env: Bindings): boolean => Boolean(inquiryAddress(env) && env.EMAIL);

/** お問い合わせの相手へ1通送る。返ってきたメールを同じ件へ入れられるよう、件ごとの印を付ける。 */
export async function sendToLead(env: Bindings, inquiry: InquiryRow, mail: { subject: string; html: string; text: string }, automatic: boolean): Promise<string> {
  const from = inquiryAddress(env);
  if (!from || !env.EMAIL) throw new Error('inquiry_mail_not_configured');
  const mark = threadHeader(inquiry.thread_token, from);
  const original = safeMessageId(inquiry.message_id);
  const result = await env.EMAIL.send({
    from: { email: from, name: 'musubo' },
    to: inquiry.email,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    headers: {
      References: original ? `${original} ${mark}` : mark,
      ...(original ? { 'In-Reply-To': original } : {}),
      ...(automatic ? { 'Auto-Submitted': 'auto-replied' } : {}),
    },
  });
  return result.messageId;
}

/** 受け付けのメール。1件につき1回だけ。迷惑の疑いと、差出人を確かめられない件には送らない（名前を使われた他人に届くのを防ぐ）。 */
export async function sendReceived(env: Bindings, inquiry: InquiryRow): Promise<void> {
  if (inquiry.spam_reason || inquiry.sender_unverified || inquiry.received_mail === 'sent') return;
  let status: 'sent' | 'failed' = 'sent';
  try {
    await sendToLead(env, inquiry, inquiryReceivedMail({
      label: formatTicketNo(inquiry.ticket_no),
      topic: inquiry.channel === 'form' ? inquiry.topic : 'メールでのお問い合わせ',
      receivedAt: inquiry.created_at,
    }), true);
  } catch {
    status = 'failed';
    logger.warn('ops_inquiries.received_mail_failed');
  }
  await setInquiryReceivedMail(env.DB, inquiry.id, status);
}

/** 運営への知らせ。届いた文と相手は、運営コンソールで見る。 */
export async function notifyOperators(env: Bindings, inquiry: InquiryRow, input: { body: string; followUp: boolean }): Promise<void> {
  const to = env.SUPPORT_NOTIFY_EMAIL || env.CONTACT_EMAIL;
  if (!to || inquiry.spam_reason) return;
  const label = formatTicketNo(inquiry.ticket_no);
  const title = `${input.followUp ? '続き ' : ''}${label}: ${inquiry.subject}`;
  const url = `${(env.ADMIN_PUBLIC_URL ?? '').replace(/\/+$/, '')}/ops/support?audience=lead&id=${encodeURIComponent(inquiry.id)}`;
  const rows = [
    { label: '相手', value: '新規のお客さま' }, { label: '会社名・店名', value: inquiry.company || '（書かれていません）' },
    { label: 'お名前', value: inquiry.name || '（書かれていません）' },
    ...(inquiry.sender_unverified && !input.followUp ? [{ label: '差出人', value: '未確認' }] : []), { label: '内容', value: inquiry.subject },
  ];
  try {
    await sendPlainMail(env, {
      to,
      subject: `【musubo お問い合わせ】${title}`,
      body: [...rows.map((row) => `${row.label}：${row.value}`), '', input.body, '', `返信は運営コンソールから：${url}`].join('\n'),
      html: supportOperatorMailHtml({ title, rows, body: `${input.body}\n\n返信は運営コンソールから：${url}`, attachmentUrls: [] }),
    });
  } catch {
    logger.warn('ops_inquiries.operator_mail_failed');
  }
}

export async function notifySpamCount(env: Bindings, count: number): Promise<void> {
  const to = env.SUPPORT_NOTIFY_EMAIL || env.CONTACT_EMAIL;
  if (!to || count < 1) return;
  const title = `迷惑の疑いで分けたお問い合わせ：${count}件`;
  const body = `この1日に${count}件を分けました。30日で自動で消えます。本物が混ざっていないか、運営コンソールの「お問い合わせ › 新規のお客さま › 迷惑の疑いを見る」で確かめてください。\n${(env.ADMIN_PUBLIC_URL ?? '').replace(/\/+$/, '')}/ops/support?audience=spam`;
  await sendPlainMail(env, { to, subject: `【musubo お問い合わせ】${title}`, body, html: supportOperatorMailHtml({ title, rows: [], body, attachmentUrls: [] }) });
}
