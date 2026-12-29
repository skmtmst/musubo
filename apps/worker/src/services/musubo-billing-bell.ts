import { createNotificationOnce } from '@line-crm/db';
import type { BillingPaymentFailure } from './billing-payment-failure.js';
import { mailJstDate, mailMoney } from './musubo-mail-layout.js';

export const BILLING_BELL_EVENT = 'billing_payment_failed';

/** 会社に1つだけ出す。どの店のベルに置くかは、いちばん先につないだLINEで決める。 */
export async function ringBillingFailure(db: D1Database, tenantId: string, failure: BillingPaymentFailure,
  phase: 'failed' | 'day_six' | 'suspended' | 'recovered'): Promise<boolean> {
  if (phase === 'recovered') return false;
  const line = await db.prepare(`SELECT line_account_id FROM musubo_line_usage
    WHERE tenant_id=? AND status IN ('active','ending') ORDER BY activated_at,line_account_id LIMIT 1`)
    .bind(tenantId).first<{ line_account_id: string }>();
  if (!line) return false;
  const deadline = mailJstDate(failure.graceDeadlineAt, true);
  const [title, body] = phase === 'failed'
    ? [`${mailMoney(failure.amountYen)}のお支払いができませんでした`, `${deadline}までにお支払いください。過ぎると、配信などが止まります。`]
    : phase === 'day_six' ? ['明日、配信などが止まります', `${deadline}までに、${mailMoney(failure.amountYen)}をお支払いください。`]
      : ['配信などを止めています', `${mailMoney(failure.amountYen)}をお支払いいただくと、すぐに戻ります。`];
  return createNotificationOnce(db, { eventType: BILLING_BELL_EVENT, title, body, channel: 'dashboard',
    metadata: { tenantId, invoiceId: failure.invoiceId, phase, amountYen: failure.amountYen },
    sameKeys: ['invoiceId', 'phase'], lineAccountId: line.line_account_id, category: 'error' });
}

/** 支払えたら、残っている知らせを「支払い済み」に変える。 */
export async function settleBillingBell(db: D1Database, invoiceId: string, amountYen: number): Promise<void> {
  await db.prepare(`UPDATE notifications SET title=?,body='お支払いを確認しました。いつもどおり使えます。',category='update'
    WHERE event_type=? AND category='error' AND CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.invoiceId') END=?`)
    .bind(`${mailMoney(amountYen)}：支払い済み`, BILLING_BELL_EVENT, invoiceId).run();
}
