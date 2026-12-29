import { getMusuboTenantBilling, getTenantBilling, type MusuboTenantBillingRecord } from '@line-crm/db';
import type { WorkerBindings } from '../worker-bindings.js';
import { trustedHostedInvoiceUrl } from './billing-payment-failure.js';
import { musuboBillingOverview } from './musubo-billing-overview.js';
import { replayMusuboBillingEvents } from './musubo-billing-events.js';
import { StripeApiError, stripeApi, stripeInvoiceSubscriptionId, type StripeEnv, type StripeInvoice } from './stripe-api.js';

export type MusuboPayNowResult =
  /** checking＝支払いは受け付けたが、結果の記録がまだ。もう一度は押させない。 */
  /** changed＝画面を開いた後に合計が変わった。支払わずに、読み直してもらう。 */
  | { state: 'paid' | 'declined' | 'checking' | 'changed'; url: null; paidSome?: true }
  | { state: 'action'; url: string }
  | { state: 'nothing'; url: null };

const ACTION_CODES = new Set(['invoice_payment_intent_requires_action', 'authentication_required', 'subscription_payment_intent_requires_action']);

/** 決済サービスで確定している未払いを、古い順に読み直す。 */
async function openInvoices(env: StripeEnv, customerId: string, billing: MusuboTenantBillingRecord): Promise<StripeInvoice[]> {
  const contracts = [billing.core_subscription_id, billing.options_subscription_id].filter(Boolean);
  const page = await stripeApi.listInvoices(env, customerId, { limit: 100 });
  return page.data.filter((invoice) => invoice.customer === customerId
    && ['open', 'uncollectible'].includes(invoice.status ?? '')
    && invoice.currency === 'jpy' && invoice.amount_due > invoice.amount_paid
    && contracts.includes(stripeInvoiceSubscriptionId(invoice))).sort((a, b) => a.created - b.created);
}

/**
 * 登録中のカードで、確定している未払いだけを支払う。新しい請求は作らない。
 * 1件の請求は決済サービスの側で1回しか支払えないので、別の画面や自動の再試行と重なっても二重に取らない。
 */
export async function payMusuboUnpaidInvoices(env: WorkerBindings, tenantId: string,
  /** 画面に出していた「今日のお支払い」の合計。 */
  shownTotalYen: number, now = new Date()): Promise<MusuboPayNowResult> {
  const [tenant, billing] = await Promise.all([getTenantBilling(env.DB, tenantId), getMusuboTenantBilling(env.DB, tenantId)]);
  if (!tenant?.stripe_customer_id || !billing) return { state: 'nothing', url: null };
  const shown = await musuboBillingOverview(env.DB, tenantId, billing);
  if (!shown.unpaidYen) return { state: 'nothing', url: null };
  if (shown.unpaidYen + (shown.restartCharge?.amountYen ?? 0) !== shownTotalYen) return { state: 'changed', url: null };
  const record = () => replayMusuboBillingEvents(env, { since: new Date(now.getTime() - 24 * 3_600_000) }).catch(() => undefined);
  let paidSome = false;
  const invoices = await openInvoices(env, tenant.stripe_customer_id, billing);
  // 画面に出していない未払いが決済サービスにあれば、記録してから読み直してもらう。
  if (invoices.reduce((sum, invoice) => sum + invoice.amount_due - invoice.amount_paid, 0) > shown.unpaidYen) {
    await record();
    return { state: 'changed', url: null };
  }
  for (const invoice of invoices) {
    try {
      const paid = await stripeApi.payInvoice(env, invoice.id);
      if (paid.id !== invoice.id || paid.status !== 'paid') return { state: 'checking', url: null };
      paidSome = true;
    } catch (error) {
      if (!(error instanceof StripeApiError)) throw error;
      if (error.resultUnknown || error.status === 409 || error.status === 429) return { state: 'checking', url: null };
      const current = await stripeApi.retrieveInvoice(env, invoice.id);
      // 別の画面や自動の再試行が先に支払っていた。
      if (current.status === 'paid') continue;
      if (error.code && ACTION_CODES.has(error.code)) {
        const url = trustedHostedInvoiceUrl(current.hosted_invoice_url);
        if (url) return { state: 'action', url };
      }
      if (error.status === 402 || error.code === 'card_declined') {
        // 先に払えた分を記録してから、残りの額を出せるようにする。
        if (paidSome) await record();
        return { state: 'declined', url: null, ...(paidSome ? { paidSome } : {}) };
      }
      throw error;
    }
  }
  // 通知を待たずに、同じ処理で記録する。まだ届いていなければ「確かめています」を出す。
  await record();
  const settled = await getMusuboTenantBilling(env.DB, tenantId);
  const unpaid = await env.DB.prepare(`SELECT 1 AS found FROM billing_invoices WHERE tenant_id=? AND subscription_id IN (?,?)
    AND status IN ('open','uncollectible') AND amount_due>amount_paid LIMIT 1`)
    .bind(tenantId, billing.core_subscription_id, billing.options_subscription_id).first();
  if (settled?.status !== 'past_due' && !unpaid) return { state: 'paid', url: null };
  return invoices.length ? { state: 'checking', url: null } : { state: 'nothing', url: null };
}
