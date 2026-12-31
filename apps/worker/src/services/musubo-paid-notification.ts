import { requireMusuboServicePeriod } from './musubo-invoice-period.js';
import { BILLING_INVOICES_PERIODS_SYNCED_KEY, getMusuboIndividualQuote, getMusuboTenantBilling, getTenantBilling, getPlatformSetting, musuboQuoteFromRecord } from '@line-crm/db';
import { jstDate, type AppliedMusuboCondition } from '@line-crm/shared';
import type { WorkerBindings } from '../worker-bindings.js';
import { adminBillingPageUrl, billingRecipient } from './billing-invoice-notifications.js';
import { settleBillingBell } from './musubo-billing-bell.js';
import { musuboBillingOverview } from './musubo-billing-overview.js';
import { musuboChargeLines, musuboCoreCharge, musuboOptionsCharge, type MusuboChargeLine } from './musubo-charge-breakdown.js';
import { musuboPaidMail } from './musubo-paid-mail.js';
import { sendPlainMail } from './plain-mail.js';
import { sendRecordedNotification } from './recorded-notification-send.js';
import { sharesOneContract } from './musubo-contract-items.js';
import { stripeApi } from './stripe-api.js';

const WINDOW_MS = 72 * 3_600_000;
const PAGE_SIZE = 100;
const BRANDS: Record<string, string> = { visa: 'Visa', mastercard: 'Mastercard', amex: 'American Express', jcb: 'JCB', diners: 'Diners Club', discover: 'Discover' };

export const cardBrandName = (brand: string): string => BRANDS[brand.toLowerCase()] ?? 'カード';
/** 税込の額に含まれる消費税（10%・1円未満切り捨て）。 */
export const includedTaxYen = (amountYen: number): number => Math.floor(amountYen * 10 / 110);

interface PaidRow {
  created_at: string; id: string; tenant_id: string; subscription_id: string | null; amount_paid: number; paid_at: string;
  period_start: string | null; period_end: string | null; addition_snapshot: string | null;
}

const PAID_SQL = `SELECT bi.created_at,bi.id,bi.tenant_id,bi.subscription_id,bi.amount_paid,bi.paid_at,bi.period_start,bi.period_end,
    a.price_snapshot_json AS addition_snapshot
  FROM billing_invoices bi JOIN musubo_tenant_billing mb ON mb.tenant_id=bi.tenant_id
    LEFT JOIN musubo_pending_additions a ON a.stripe_invoice_id=bi.id AND a.tenant_id=bi.tenant_id
  WHERE bi.status='paid' AND bi.amount_due>0 AND bi.amount_paid>=bi.amount_due AND bi.paid_at IS NOT NULL
    AND (a.id IS NOT NULL OR bi.subscription_id IN (mb.core_subscription_id,mb.options_subscription_id))`;

const noon = (day: string) => `${day}T12:00:00+09:00`;
const dayBefore = (value: string) => jstDate(new Date(Date.parse(value) - 86_400_000));

/** 入金を確かめた請求1件に1回だけ送る。未払いを支払った時も、この1通だけにする。 */
export async function deliverMusuboPaidNotice(env: WorkerBindings, invoiceId: string): Promise<boolean> {
  const row = await env.DB.prepare(`${PAID_SQL} AND bi.id=?`).bind(invoiceId).first<PaidRow>();
  if (!row) return false;
  if (row.addition_snapshot === null) requireMusuboServicePeriod(row);
  await settleBillingBell(env.DB, row.tenant_id);
  const sourceId = `billing-invoice:${row.id}:paid`;
  const [recipient, billing, tenant] = await Promise.all([billingRecipient(env.DB, row.tenant_id),
    getMusuboTenantBilling(env.DB, row.tenant_id), getTenantBilling(env.DB, row.tenant_id)]);
  const billingUrl = adminBillingPageUrl(env);
  if (!recipient || !billing || !billingUrl) return false;

  // 同じ日のもう1つの請求の記録がまだでも、「次の請求」を今日と書かない。
  const overview = await musuboBillingOverview(env.DB, row.tenant_id, billing,
    jstDate(new Date(Date.parse(row.paid_at) + 86_400_000)));
  let start = row.period_start ?? row.paid_at;
  let last = row.period_end ? dayBefore(row.period_end) : jstDate(new Date(row.paid_at));
  let lines: MusuboChargeLine[] = [];
  if (row.addition_snapshot !== null) {
    const snapshot = JSON.parse(row.addition_snapshot) as { monthlyPeriod?: { end: string }; annualPeriod?: { end: string } | null };
    const end = snapshot.annualPeriod?.end ?? snapshot.monthlyPeriod?.end;
    start = row.paid_at;
    if (end) last = dayBefore(noon(end));
    lines = [{ label: 'LINEの追加（日割り）', amountYen: row.amount_paid }];
  } else {
    const isCore = row.subscription_id === billing.core_subscription_id;
    const combined = sharesOneContract(billing);
    lines = [{ label: combined ? '利用料' : isCore ? 'LINE基本料金' : '追加の料金', amountYen: row.amount_paid }];
    const usage = (await env.DB.prepare(`SELECT friend_count_excluding_blocked AS friends,google_business_count AS googleBusiness,
      instagram_count AS instagram FROM musubo_line_usage WHERE tenant_id=? AND status IN ('active','ending')`)
      .bind(row.tenant_id).all<{ friends: number | null; googleBusiness: number; instagram: number }>()).results
      .map((item) => ({ ...item, friends: item.friends ?? 0 }));
    const quoteRow = billing.quote_id ? await getMusuboIndividualQuote(env.DB, billing.quote_id) : null;
    const terms = { condition: JSON.parse(billing.pricing_snapshot_json) as AppliedMusuboCondition,
      quote: quoteRow ? musuboQuoteFromRecord(quoteRow) : null, interval: billing.billing_interval };
    if (usage.length) {
      const detail = musuboChargeLines({ terms,
        ...(isCore ? { core: musuboCoreCharge(terms, usage, jstDate(new Date(start))) } : {}),
        ...(!isCore || combined ? { options: musuboOptionsCharge(terms, usage) } : {}) });
      // 今の契約から出した内訳が、受け取った額とちょうど同じ時だけ、くわしく書く。
      if (detail.length && detail.reduce((sum, line) => sum + line.amountYen, 0) === row.amount_paid) lines = detail;
    }
  }
  const card = tenant?.stripe_customer_id
    ? await stripeApi.retrieveDefaultCard(env, tenant.stripe_customer_id).catch(() => null) : null;
  // 止まっていた会社が戻った時は、同じ日に新しい期間の分も請求する。
  const next = overview.restartCharge ?? overview.nextCharge;
  const renewal = overview.annualRenewal;
  const mail = musuboPaidMail({
    paidAt: row.paid_at, periodStart: start, periodLast: noon(last), lines, amountYen: row.amount_paid,
    taxYen: includedTaxYen(row.amount_paid), card: card ? `${cardBrandName(card.brand)} •••• ${card.last4}` : '登録のカード',
    next: next ? { at: noon(next.date), amountYen: next.amountYen,
      ...(overview.restartCharge ? { label: '今日からの利用料' } : {}) } : null,
    ...(renewal ? { renewal: { at: noon(renewal.date), amountYen: renewal.amountYen } } : {}), billingUrl,
  });
  // 本文は送る時の契約で変わる。印を先に付けた1回だけが送り、作り直して2通目を出さない。
  const claimed = await env.DB.prepare(`INSERT OR IGNORE INTO billing_events (id,type,tenant_id,summary) VALUES (?,'notice.paid',?,'completed')`)
    .bind(`notice:paid:${row.id}`, row.tenant_id).run();
  if (claimed.meta.changes !== 1) return true;
  await sendRecordedNotification(env.DB, { sourceId, channel: 'email', recipient, payload: JSON.stringify(mail),
    send: () => sendPlainMail(env, { to: recipient, subject: mail.subject, body: mail.text, html: mail.html }) });
  return true;
}

/** 入金の記録の後に送信が途切れた分を拾う。過去の請求の利用期間を読み直す前の入金には送らない。 */
export async function sweepMusuboPaidNotices(env: WorkerBindings, now = new Date()): Promise<{ checked: number; failed: number }> {
  const periodsSyncedAt = await getPlatformSetting(env.DB, BILLING_INVOICES_PERIODS_SYNCED_KEY);
  if (!periodsSyncedAt) return { checked: 0, failed: 0 };
  const periodsStartedAt = await getPlatformSetting(env.DB, 'billing_invoices_periods_sync_started_at') ?? periodsSyncedAt;
  const rows = await env.DB.prepare(`${PAID_SQL} AND julianday(bi.paid_at)>=MAX(julianday(?),julianday(?))
      AND NOT EXISTS (SELECT 1 FROM billing_events e WHERE e.id='notice:paid:'||bi.id)
    ORDER BY julianday(bi.paid_at) LIMIT ?`).bind(new Date(now.getTime() - WINDOW_MS).toISOString(), periodsStartedAt, PAGE_SIZE).all<PaidRow>();
  let failed = 0;
  for (const row of rows.results ?? []) {
    try { if (!await deliverMusuboPaidNotice(env, row.id)) failed += 1; }
    catch { failed += 1; }
  }
  return { checked: rows.results?.length ?? 0, failed };
}
