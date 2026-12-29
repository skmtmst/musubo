import { getMusuboTenantBilling } from '@line-crm/db';
import { getBillingPaymentFailure } from './billing-payment-failure.js';
import { stripeApi, type StripeEnv } from './stripe-api.js';

type Env = StripeEnv & { DB: D1Database };

const LIMIT = 10;
const holdId = (tenantId: string) => `musubo-hold:${tenantId}`;

async function setPaused(env: Env, tenantId: string, paused: boolean): Promise<void> {
  const billing = await getMusuboTenantBilling(env.DB, tenantId);
  for (const id of [billing?.core_subscription_id, billing?.options_subscription_id]) {
    if (!id) continue;
    const current = await stripeApi.retrieveSubscription(env, id);
    if (current.metadata?.tenant_id !== tenantId) throw new Error('The contract does not belong to this tenant');
    if (['canceled', 'incomplete_expired'].includes(current.status) || Boolean(current.pause_collection) === paused) continue;
    const changed = await stripeApi.setMusuboCollectionPaused(env, id, paused);
    if (Boolean(changed.pause_collection) !== paused) throw new Error('The billing pause was not confirmed');
  }
}

/**
 * 7日を過ぎて止まっている間は、新しい請求をしない。支払って戻ったら、次の請求日から請求する。
 * 止めた事は billing_events に1行で残し、戻す時に使う。何度動いても結果は同じ。
 */
export async function sweepMusuboSuspendedHolds(env: Env, now = new Date()): Promise<{ held: number; released: number; failed: number }> {
  const result = { held: 0, released: 0, failed: 0 };
  if (!env.STRIPE_SECRET_KEY) return result;
  const overdue = await env.DB.prepare(`SELECT tenant_id,core_subscription_id,options_subscription_id FROM musubo_tenant_billing b
    WHERE status='past_due' AND core_subscription_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM billing_events e WHERE e.id='musubo-hold:'||b.tenant_id AND e.summary='held')
      AND EXISTS (SELECT 1 FROM billing_events e WHERE e.tenant_id=b.tenant_id AND e.type='invoice.payment_failed'
        AND julianday(e.received_at)<=julianday(?)-6)
    ORDER BY b.tenant_id LIMIT 100`).bind(now.toISOString())
    .all<{ tenant_id: string; core_subscription_id: string; options_subscription_id: string | null }>();
  for (const row of overdue.results ?? []) {
    if (result.held + result.failed >= LIMIT) break;
    try {
      const failure = await getBillingPaymentFailure(env.DB, { id: row.tenant_id, plan_status: 'past_due',
        stripe_subscription_id: row.core_subscription_id, optionsSubscriptionId: row.options_subscription_id }, now);
      if (failure?.state !== 'suspended') continue;
      await setPaused(env, row.tenant_id, true);
      await env.DB.prepare(`INSERT INTO billing_events (id,type,tenant_id,summary) VALUES (?,'musubo.hold',?,'held')
        ON CONFLICT(id) DO UPDATE SET summary='held'`).bind(holdId(row.tenant_id), row.tenant_id).run();
      result.held += 1;
    } catch { result.failed += 1; }
  }
  const settled = await env.DB.prepare(`SELECT e.tenant_id FROM billing_events e
    JOIN musubo_tenant_billing b ON b.tenant_id=e.tenant_id
    WHERE e.type='musubo.hold' AND e.summary='held' AND b.status<>'past_due' LIMIT ?`).bind(LIMIT).all<{ tenant_id: string }>();
  for (const row of settled.results ?? []) {
    try {
      await setPaused(env, row.tenant_id, false);
      await env.DB.prepare("UPDATE billing_events SET summary='released' WHERE id=?").bind(holdId(row.tenant_id)).run();
      result.released += 1;
    } catch { result.failed += 1; }
  }
  return result;
}
