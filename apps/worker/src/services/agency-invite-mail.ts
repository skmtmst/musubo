import type { Env } from '../worker-env.js';
import { agencyInviteMailHtml } from './musubo-notice-mails.js';
import { sendPlainMail } from './plain-mail.js';

/** 社外の人に送るので、運営メンバーの招待より長くする。 */
export const AGENCY_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export async function sendAgencyInviteMail(
  env: Env['Bindings'], input: { email: string; agencyName: string; contactName: string; acceptUrl: string; existingAccount: boolean },
): Promise<void> {
  await sendPlainMail(env, {
    to: input.email,
    subject: '【musubo】代理店の画面へのご招待',
    body: [
      `${input.agencyName}`,
      `${input.contactName} 様`,
      '',
      'musubo の代理店の画面にご招待します。お店に渡す登録リンクと、月ごとの報酬を見られます。',
      '',
      input.existingAccount
        ? '次の URL を開いて進んでください。パスワードは、いまお使いの musubo と同じです。'
        : '次の URL を開いて、お名前とパスワードを決めてください。続けて二段階認証を設定すると、画面に入れます。',
      input.acceptUrl,
      '',
      'この URL の有効期限は 7 日です。期限が過ぎたときは、musubo の担当者に送り直しをご依頼ください。',
      'お心当たりが無い場合は、このメールを破棄してください。登録は行われません。',
    ].join('\n'),
    html: agencyInviteMailHtml(input),
  });
}
