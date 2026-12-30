import { getMusuboIndividualQuote, getMusuboTenantBilling, musuboQuoteFromRecord, type MusuboTenantBillingRecord } from '@line-crm/db';
import { friendAllowanceForLineCount, jstDate, jstDateOffset, lineBasicDiscountForDate, type AppliedMusuboCondition } from '@line-crm/shared';
import type { WorkerBindings } from '../worker-bindings.js';
import { adminBillingPageUrl, billingRecipient } from './billing-invoice-notifications.js';
import { musuboBillingOverview } from './musubo-billing-overview.js';
import { musuboPriceChangeMail } from './musubo-paid-mail.js';
import { sendPlainMail } from './plain-mail.js';
import { sendRecordedNotification } from './recorded-notification-send.js';

/** 友だちの数は毎日動くので、請求の7日前から見る。 */
const WINDOW_DAYS = 7;
const PAGE_SIZE = 100;

/** 同じ種類の、ひとつ前の請求の合計。1か月前の定期の請求だけを見て、無料の期間や再開の時の0円とは比べない。 */
async function previousCharge(db: D1Database, billing: MusuboTenantBillingRecord, nextDate: string): Promise<{ amountYen: number; date: string } | null> {
  // 年払いの「次の請求」は毎月の追加の料金。LINEの料金は、年の更新の30日前に別に知らせる。
  const contracts = billing.billing_interval === 'year' ? [billing.options_subscription_id]
    : [...new Set([billing.core_subscription_id, billing.options_subscription_id])];
  let amountYen = 0; let date: string | null = null;
  for (const id of contracts) {
    if (!id) return null;
    const row = await db.prepare(`SELECT amount_due,created_at FROM billing_invoices WHERE subscription_id=? AND tenant_id=?
      AND status IN ('paid','open','uncollectible') ORDER BY julianday(created_at) DESC LIMIT 1`)
      .bind(id, billing.tenant_id).first<{ amount_due: number; created_at: string }>();
    if (!row) return null;
    const age = (Date.parse(`${nextDate}T00:00:00+09:00`) - Date.parse(row.created_at)) / 86_400_000;
    if (!(age > 26 && age < 33)) return null;
    if (id === billing.core_subscription_id && row.amount_due === 0 && lineBasicDiscountForDate(
      JSON.parse(billing.pricing_snapshot_json) as AppliedMusuboCondition, jstDate(new Date(row.created_at))) !== 100) return null;
    amountYen += row.amount_due;
    if (!date || row.created_at < date) date = row.created_at;
  }
  return date ? { amountYen, date } : null;
}

async function deliver(env: WorkerBindings, tenantId: string, now: Date): Promise<'sent' | 'none' | 'failed'> {
  const billing = await getMusuboTenantBilling(env.DB, tenantId);
  if (!billing || billing.status !== 'active' || billing.termination_requested_at) return 'none';
  const overview = await musuboBillingOverview(env.DB, tenantId, billing);
  const next = overview.nextCharge;
  if (!next || (billing.billing_interval === 'year' && !overview.annualRenewal)) return 'none';
  const days = (Date.parse(`${next.date}T00:00:00+09:00`) - now.getTime()) / 86_400_000;
  if (days <= 0 || days > WINDOW_DAYS) return 'none';
  const previous = await previousCharge(env.DB, billing, next.date);
  if (!previous || previous.amountYen === next.amountYen) return 'none';
  const id = `notice:price-change:${tenantId}:${next.date}`;
  if (await env.DB.prepare('SELECT 1 AS found FROM billing_events WHERE id=?').bind(id).first()) return 'none';
  const usage = (await env.DB.prepare(`SELECT friend_count_excluding_blocked AS friends,friend_count_measured_on AS measured
    FROM musubo_line_usage WHERE tenant_id=? AND status IN ('active','ending')`).bind(tenantId)
    .all<{ friends: number | null; measured: string | null }>()).results;
  if (!usage.length || usage.some((row) => row.friends === null || row.measured !== jstDateOffset(-1))) return 'none';
  // 自分で足した・減らした分は、その操作の知らせで伝えている。
  const own = await env.DB.prepare(`SELECT 1 AS found WHERE
      EXISTS (SELECT 1 FROM musubo_pending_additions WHERE tenant_id=?1 AND status='activated' AND julianday(updated_at)>=julianday(?2))
      OR EXISTS (SELECT 1 FROM musubo_line_removals WHERE tenant_id=?1
        AND (status IN ('requested','scheduled','cancelling') OR (status='ended' AND julianday(effective_at)>julianday(?2))))`)
    .bind(tenantId, previous.date).first();
  if (own) return 'none';

  const condition = JSON.parse(billing.pricing_snapshot_json) as AppliedMusuboCondition;
  const quoteRow = billing.quote_id ? await getMusuboIndividualQuote(env.DB, billing.quote_id) : null;
  const quote = quoteRow ? musuboQuoteFromRecord(quoteRow) : null;
  const discountEnded = !quote && billing.billing_interval === 'month'
    && lineBasicDiscountForDate(condition, jstDate(new Date(previous.date))) > lineBasicDiscountForDate(condition, next.date);
  const allowance = friendAllowanceForLineCount(quote && quote.plannedLineCount > 10 ? quote.plannedLineCount : usage.length,
    quote?.finalSchedule ?? condition.schedule);
  const friendCharge = next.lines.some((line) => line.label === '友だちの追加');
  const over = usage.reduce((sum, row) => sum + row.friends!, 0) > allowance;
  const reason = discountEnded ? '割引の期間が終わるため、次の請求から元の料金に戻ります。'
    : next.amountYen > previous.amountYen && over && friendCharge
      ? `友だちの数が${allowance.toLocaleString('ja-JP')}人を超えたため、追加の料金がかかります。`
      : '友だちの数が変わったため、次の請求額が変わります。';

  const recipient = await billingRecipient(env.DB, tenantId);
  const billingUrl = adminBillingPageUrl(env);
  if (!recipient || !billingUrl) return 'failed';
  const claimed = await env.DB.prepare(`INSERT OR IGNORE INTO billing_events (id,type,tenant_id,summary)
    VALUES (?,'notice.price_change',?,'completed')`).bind(id, tenantId).run();
  if (claimed.meta.changes !== 1) return 'none';
  const mail = musuboPriceChangeMail({ chargeAt: `${next.date}T12:00:00+09:00`, beforeYen: previous.amountYen,
    afterYen: next.amountYen, reason, billingUrl });
  await sendRecordedNotification(env.DB, { sourceId: id, channel: 'email', recipient, payload: JSON.stringify(mail),
    send: () => sendPlainMail(env, { to: recipient, subject: mail.subject, body: mail.text, html: mail.html }) });
  return 'sent';
}

/** 友だちの数や割引の終わりで次の請求額が変わる時に、1回の請求につき1通だけ送る。 */
export async function sweepMusuboPriceChangeNotices(env: WorkerBindings, now = new Date()): Promise<{ sent: number; failed: number }> {
  const today = jstDate(now);
  const until = jstDate(new Date(now.getTime() + WINDOW_DAYS * 86_400_000));
  const condition = `status='active' AND termination_requested_at IS NULL
    AND substr(next_monthly_charge_at,1,10)>? AND substr(next_monthly_charge_at,1,10)<=?`;
  const total = await env.DB.prepare(`SELECT COUNT(*) AS n FROM musubo_tenant_billing WHERE ${condition}`)
    .bind(today, until).first<{ n: number }>();
  // 額が変わらない会社にも順番が回るように、5分ごとにページを進める。
  const pages = Math.max(1, Math.ceil((total?.n ?? 0) / PAGE_SIZE));
  const page = Math.floor(now.getTime() / 300_000) % pages;
  const rows = await env.DB.prepare(`SELECT tenant_id FROM musubo_tenant_billing WHERE ${condition}
    ORDER BY tenant_id LIMIT ? OFFSET ?`).bind(today, until, PAGE_SIZE, page * PAGE_SIZE).all<{ tenant_id: string }>();
  const result = { sent: 0, failed: 0 };
  for (const row of rows.results ?? []) {
    try {
      const state = await deliver(env, row.tenant_id, now);
      if (state === 'sent') result.sent += 1;
      if (state === 'failed') result.failed += 1;
    } catch { result.failed += 1; }
  }
  return result;
}
