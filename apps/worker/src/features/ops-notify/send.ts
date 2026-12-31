import { logger } from '@line-crm/shared/server';
import type { WorkerBindings } from '../../worker-bindings.js';
import { musuboNoticeMailHtml } from '../../services/musubo-notice-mail.js';
import { sendPlainMail } from '../../services/plain-mail.js';
import { notifyRecipients } from './recipients.js';

export interface OperatorMail { subject: string; body: string; html?: string }

/** 宛先の全員に、1人ずつ別のメールで同時に送る。1人に送れなくても、残りの全員には送る。届けた数を返す。 */
export async function mailOperators(env: WorkerBindings, mail: OperatorMail, send: (to: string) => Promise<unknown> = (to) => sendPlainMail(env, { to, ...mail })): Promise<{ sent: number; failed: number }> {
  const recipients = await notifyRecipients(env);
  const results = await Promise.allSettled(recipients.map((to) => send(to)));
  const sent = results.filter((result) => result.status === 'fulfilled').length;
  if (sent < results.length) logger.warn('ops_notify.some_mails_failed');
  return { sent, failed: results.length - sent };
}

export const sendConfirmMail = (env: WorkerBindings, input: { email: string; staffName: string; url: string }): Promise<void> => {
  const title = 'このアドレスで、運営のメールを受け取りますか？';
  const text = `${input.staffName} さんが、musubo の運営に届くメールの宛先に、このアドレスを追加しました。お問い合わせが届いた時や、請求で確認が必要な時に、メールが届きます。`;
  const note = '7日の間使えます。心当たりが無い時は、何もしなくて大丈夫です。メールは届きません。';
  const html = musuboNoticeMailHtml({ eyebrow: '運営へのお知らせ', title, blocks: [{ kind: 'text', text }, { kind: 'button', url: input.url, label: '受け取る' }, { kind: 'note', text: note }] });
  return sendPlainMail(env, { to: input.email, subject: '【musubo 運営】メールの宛先の確認', body: [title, '', text, '', `受け取る時は、次を開いてください：${input.url}`, '', note].join('\n'), ...(html ? { html } : {}) });
};
