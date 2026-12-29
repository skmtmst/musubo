import { bumpAuthThrottle, createInquiry, hasInquiryRequest, inquirySenderHistory } from '@line-crm/db';
import type { Env } from '../../worker-env.js';
import { sha256Hex } from '../../middleware/auth/credentials/auth.js';
import { notifyOperators, sendReceived } from './outgoing.js';
import { formSpamReason, sameTextKey, type InquiryForm } from './rules.js';

/** IPv6 は1人が無数の番号を持てるので、契約ごとの前半分で数える。 */
const networkOf = (ip: string | null): string => !ip ? 'unknown' : ip.includes(':') ? ip.toLowerCase().split(':').slice(0, 4).join(':') : ip;

const HOUR_MS = 60 * 60_000;
const IP_PER_HOUR = 5;
const EMAIL_PER_DAY = 5;

export type IntakeResult = 'accepted' | 'too_many_hour' | 'too_many_day';

/** フォームから1件を受け付ける。メールは後ろで送り、送れなくても受け付けは取り消さない。 */
export async function acceptInquiryForm(
  env: Env['Bindings'], form: InquiryForm, ip: string | null, later: (work: Promise<unknown>) => void,
): Promise<IntakeResult> {
  // 通信が切れて送信が重なる時は、同じ番号で届く。回数にも数えない。
  if (await hasInquiryRequest(env.DB, form.requestId)) return 'accepted';
  if (await bumpAuthThrottle(env.DB, `inquiry:ip:${await sha256Hex(networkOf(ip))}`, HOUR_MS) > IP_PER_HOUR) return 'too_many_hour';
  if (await bumpAuthThrottle(env.DB, `inquiry:mail:${await sha256Hex(form.email)}`, 24 * HOUR_MS) > EMAIL_PER_DAY) return 'too_many_day';
  const bodyHash = await sha256Hex(sameTextKey(form.body));
  const inquiry = await createInquiry(env.DB, {
    requestId: form.requestId, channel: 'form', company: form.company, name: form.name, email: form.email,
    topic: form.topic, subject: form.topic, body: form.body, bodyHash, source: form.source, messageId: null,
    spamReason: formSpamReason(form, await inquirySenderHistory(env.DB, form.email, bodyHash)),
  });
  if (inquiry && !inquiry.spam_reason) {
    later((async () => {
      await sendReceived(env, inquiry);
      await notifyOperators(env, inquiry, { body: form.body || '（くわしい内容は書かれていません）', followUp: false });
    })());
  }
  return 'accepted';
}
