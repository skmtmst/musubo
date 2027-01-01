import { logger } from '@line-crm/shared/server';
import type { Env } from '../worker-env.js';
import { mailFromName, MUSUBO_FROM_NAME } from './mail-from-name.js';
import { markMailNotSent } from './mail-not-sent.js';

export type MusuboSenderEnv = Partial<Pick<Env['Bindings'], 'EMAIL' | 'MUSUBO_NOTICE_EMAIL'>>;
export interface MusuboMail { to: string; subject: string; body: string; html?: string; fromName?: string }

/** 受け付ける前に断られた失敗。相手には届いていないので、別の道で送り直してよい。配信停止の一覧は送る口ごとで、受信箱の満杯でも載る。 */
const REFUSED = new Set([
  'E_SENDER_NOT_VERIFIED', 'E_SENDER_DOMAIN_NOT_AVAILABLE', 'E_SENDER_DOMAIN_NOT_CONFIGURED', 'E_EMAIL_SENDING_NOT_READY',
  'E_RECIPIENT_NOT_ALLOWED', 'E_RECIPIENT_PLAN_RESTRICTED', 'E_ACCOUNT_SUSPENDED', 'E_RATE_LIMIT_EXCEEDED', 'E_DAILY_LIMIT_EXCEEDED',
  'E_RECIPIENT_SUPPRESSED', 'E_VALIDATION_ERROR', 'E_FIELD_MISSING', 'E_CONTENT_TOO_LARGE',
]);

/**
 * musubo のお知らせを、musubo.jp の差出人で送る。送れたら true。
 * false の時は、呼び出し側が今までの道（然-NEN- と共有のサーバー）で送る：設定が無い環境・然-NEN- の件名・受け付ける前に断られた時。
 * 届いたか分からない失敗は、そのまま投げる。別の道で送ると2通届くため。
 */
export async function sendFromMusubo(env: MusuboSenderEnv, mail: MusuboMail): Promise<boolean> {
  const from = env.MUSUBO_NOTICE_EMAIL?.trim().toLowerCase();
  if (!from || !env.EMAIL || (mail.fromName || mailFromName(mail.subject)) !== MUSUBO_FROM_NAME) return false;
  try {
    await env.EMAIL.send({
      from: { email: from, name: MUSUBO_FROM_NAME },
      to: mail.to,
      // 共有のサーバーと同じく、件名の改行は空白にする。
      subject: mail.subject.replace(/[\r\n]+/g, ' '),
      text: mail.body,
      ...(mail.html ? { html: mail.html } : {}),
      // 不在の自動返信が返ってこないようにする。
      headers: { 'Auto-Submitted': 'auto-generated' },
    });
    return true;
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === 'string' && REFUSED.has(code)) {
      // 決まった表の番号だけが入る。
      logger.warn(`musubo_mail.refused.${code}`);
      return false;
    }
    // 送る口の文には宛先が入るかもしれない。番号だけにして、記録や画面へ残さない。
    const failure = new Error(`musubo_mail_failed:${typeof code === 'string' && /^E_[A-Z_]{1,60}$/.test(code) ? code : 'unknown'}`);
    if (code === 'E_DELIVERY_FAILED') markMailNotSent(failure);
    throw failure;
  }
}

/** 送るだけのアドレス。検証のアドレスに来た物も本番の Worker に届くので、両方を見分ける。 */
export const isMusuboNoticeRecipient = (to: string): boolean => /^notice(?:-stg)?@musubo\.jp$/i.test(to.trim());
