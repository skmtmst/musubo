import { getMusuboTenantBilling } from '@line-crm/db';
import type { WorkerBindings } from '../worker-bindings.js';
import { getBillingPaymentFailure } from './billing-payment-failure.js';
import { reportLostContract } from './musubo-ops-notice.js';
import { stripeApi } from './stripe-api.js';

const PAGE_SIZE = 50;
const holdId = (tenantId: string) => `musubo-hold:${tenantId}`;

async function setPaused(env: WorkerBindings, tenantId: string, paused: boolean): Promise<void> {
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

/** 5分ごとの回でページを進め、失敗が続く会社が後ろの会社を塞がないようにする。 */
async function page<T>(db: D1Database, columns: string, from: string, order: string, values: unknown[], now: Date): Promise<T[]> {
  const total = await db.prepare(`SELECT COUNT(*) AS n ${from}`).bind(...values).first<{ n: number }>();
  const pages = Math.max(1, Math.ceil((total?.n ?? 0) / PAGE_SIZE));
  const offset = (Math.floor(now.getTime() / 300_000) % pages) * PAGE_SIZE;
  return (await db.prepare(`SELECT ${columns} ${from} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .bind(...values, PAGE_SIZE, offset).all<T>()).results;
}

/**
 * 7日を過ぎて止まっている間と、LINEの契約が消えて使えない間は、新しい請求をしない。支払って戻ったら、また請求する。
 * 止める前に billing_events へ1行残し、途中で切れても、戻す時に必ず拾う。何度動いても結果は同じ。
 */
export async function sweepMusuboSuspendedHolds(env: WorkerBindings, now = new Date()): Promise<{ held: number; released: number; failed: number }> {
  const result = { held: 0, released: 0, failed: 0 };
  if (!env.STRIPE_SECRET_KEY) return result;
  const event = (type: string) => `EXISTS (SELECT 1 FROM billing_events e WHERE e.tenant_id=b.tenant_id AND ${type})`;
  const lost = event(`e.type='customer.subscription.deleted'
    AND CASE WHEN json_valid(e.summary) THEN json_extract(e.summary,'$.subscriptionId') END=b.core_subscription_id`);
  const overdue = await page<{ tenant_id: string; core_subscription_id: string; options_subscription_id: string | null; lost: number }>(env.DB,
    `b.tenant_id,b.core_subscription_id,b.options_subscription_id,${lost} AS lost`,
    `FROM musubo_tenant_billing b WHERE b.status='past_due' AND b.core_subscription_id IS NOT NULL
      AND NOT ${event("e.id='musubo-hold:'||b.tenant_id AND e.summary='held'")}
      AND (${lost} OR ${event(`e.type IN ('invoice.payment_failed','invoice.marked_uncollectible')
        AND CASE WHEN json_valid(e.summary) THEN json_extract(e.summary,'$.created') END<=?`)})`,
    'b.tenant_id', [Math.floor(now.getTime() / 1000) - 7 * 86_400], now);
  for (const row of overdue) {
    try {
      if (row.lost) await reportLostContract(env, row.tenant_id, row.core_subscription_id);
      else {
        const failure = await getBillingPaymentFailure(env.DB, { id: row.tenant_id, plan_status: 'past_due',
          stripe_subscription_id: row.core_subscription_id, optionsSubscriptionId: row.options_subscription_id }, now);
        if (failure?.state !== 'suspended') continue;
      }
      await env.DB.prepare(`INSERT INTO billing_events (id,type,tenant_id,summary) VALUES (?,'musubo.hold',?,'holding')
        ON CONFLICT(id) DO UPDATE SET summary='holding'`).bind(holdId(row.tenant_id), row.tenant_id).run();
      await setPaused(env, row.tenant_id, true);
      await env.DB.prepare("UPDATE billing_events SET summary='held' WHERE id=? AND summary='holding'").bind(holdId(row.tenant_id)).run();
      result.held += 1;
    } catch { result.failed += 1; }
  }
  const settled = await page<{ tenant_id: string }>(env.DB, 'e.tenant_id', `FROM billing_events e
    JOIN musubo_tenant_billing b ON b.tenant_id=e.tenant_id
    WHERE e.type='musubo.hold' AND e.summary IN ('holding','held') AND b.status<>'past_due'`, 'e.tenant_id', [], now);
  for (const row of settled) {
    try {
      await setPaused(env, row.tenant_id, false);
      await env.DB.prepare("UPDATE billing_events SET summary='released' WHERE id=?").bind(holdId(row.tenant_id)).run();
      result.released += 1;
    } catch { result.failed += 1; }
  }
  return result;
}
