import { getMusuboTenantBilling, getPlatformSetting, getTenantBillingByStripeCustomer, setPlatformSetting } from '@line-crm/db';
import type { WorkerBindings } from '../worker-bindings.js';
import { reportLostContract } from './musubo-ops-notice.js';
import { processMusuboBillingEvent } from './musubo-billing-webhook.js';
import { stripeApi, stripeExpandableId, type StripeEvent } from './stripe-api.js';

const EVENT_TYPES = ['invoice.paid', 'invoice.payment_failed', 'invoice.voided', 'invoice.marked_uncollectible',
  'customer.subscription.deleted'] as const;
const CHECKED_AT_KEY = 'musubo_billing_events_checked_at';
const CHECK_EVERY_MS = 30 * 60_000;
/** 通知の再送は3日で終わる。それより長く読み直し、止まっていた間の分も拾う。 */
const LOOKBACK_MS = 7 * 24 * 3_600_000;
/** 届いたばかりの通知は、いつもの受け口に任せる。 */
const SETTLE_MS = 10 * 60_000;
const MAX_PAGES = 20;

type Env = WorkerBindings;

async function unprocessed(db: D1Database, events: StripeEvent[]): Promise<StripeEvent[]> {
  const done = new Set<string>();
  for (let from = 0; from < events.length; from += 50) {
    const ids = events.slice(from, from + 50).map((event) => event.id);
    const rows = await db.prepare(`SELECT id FROM billing_events WHERE summary<>'pending'
      AND id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<{ id: string }>();
    for (const row of rows.results ?? []) done.add(row.id);
  }
  return events.filter((event) => !done.has(event.id));
}

async function apply(env: WorkerBindings, event: StripeEvent): Promise<'applied' | 'skipped' | 'unresolved'> {
  const db = env.DB;
  const customerId = stripeExpandableId(event.data.object.customer);
  const tenant = customerId ? await getTenantBillingByStripeCustomer(db, customerId) : null;
  if (!customerId || tenant?.plan_key !== 'musubo') return 'skipped';
  const billing = await getMusuboTenantBilling(db, tenant.id);
  if (!billing) return 'unresolved';
  if (event.type.startsWith('invoice.')) {
    const conflict = await db.prepare('SELECT 1 AS found FROM billing_invoices WHERE id=? AND tenant_id<>?')
      .bind(stripeExpandableId(event.data.object.id), tenant.id).first();
    if (conflict) return 'unresolved';
  }
  await db.prepare('INSERT OR IGNORE INTO billing_events (id,type,tenant_id,summary) VALUES (?,?,?,?)')
    .bind(event.id, event.type, tenant.id, 'pending').run();
  const result = await processMusuboBillingEvent({ db, event, tenantId: tenant.id, customerId, billing,
    products: { core: env.STRIPE_PRODUCT_MUSUBO_CORE, options: env.STRIPE_PRODUCT_MUSUBO_OPTIONS } });
  if (result === 'completed' && event.type === 'customer.subscription.deleted') {
    await reportLostContract(env, tenant.id, stripeExpandableId(event.data.object.id));
  }
  return result === 'completed' ? 'applied' : result === 'duplicate' ? 'skipped' : 'unresolved';
}

/**
 * 決済サービスに残っている通知を読み直し、受け取れなかった分だけを、届いた時と同じ処理に通す。
 * 受け取り済みかどうかは通知の番号で見るので、何度動いても結果は同じ。
 */
export async function replayMusuboBillingEvents(env: Env, input: {
  since: Date; until?: Date; invoiceIds?: readonly string[];
}): Promise<{ applied: number; unresolved: number; failed: number }> {
  const found: StripeEvent[] = [];
  let startingAfter: string | undefined;
  let truncated = 0;
  for (let page = 0; ; page += 1) {
    // 多すぎて読み切れない時も、読めた分は通す。残りがある事は、失敗として知らせる。
    if (page >= MAX_PAGES) { truncated = 1; break; }
    const list = await stripeApi.listEvents(env, { types: EVENT_TYPES, createdGte: Math.floor(input.since.getTime() / 1000),
      ...(input.until ? { createdLte: Math.floor(input.until.getTime() / 1000) } : {}), startingAfter });
    found.push(...list.data);
    if (!list.has_more) break;
    startingAfter = list.data.at(-1)?.id;
    if (!startingAfter) throw new Error('Billing event paging cursor is missing');
  }
  const only = input.invoiceIds ? new Set(input.invoiceIds) : null;
  const wanted = found.filter((event) => !only || only.has(String(event.data.object.id)));
  // 新しい順に返るので、起きた順に直してから通す。
  const events = (await unprocessed(env.DB, wanted)).reverse().sort((a, b) => a.created - b.created);
  const result = { applied: 0, unresolved: 0, failed: truncated };
  for (const event of events) {
    try {
      const state = await apply(env, event);
      if (state === 'applied') result.applied += 1;
      if (state === 'unresolved') result.unresolved += 1;
    } catch { result.failed += 1; }
  }
  return result;
}

export async function sweepMissedMusuboBillingEvents(env: Env, now = new Date()): Promise<{ applied: number; failed: number } | null> {
  if (!env.STRIPE_SECRET_KEY) return null;
  const last = await getPlatformSetting(env.DB, CHECKED_AT_KEY);
  if (last && now.getTime() - Date.parse(last) < CHECK_EVERY_MS) return null;
  const contract = await env.DB.prepare('SELECT 1 AS found FROM musubo_tenant_billing WHERE core_subscription_id IS NOT NULL LIMIT 1').first();
  if (!contract) return null;
  const result = await replayMusuboBillingEvents(env, {
    since: new Date(now.getTime() - LOOKBACK_MS), until: new Date(now.getTime() - SETTLE_MS) });
  await setPlatformSetting(env.DB, CHECKED_AT_KEY, now.toISOString(), 'system');
  return { applied: result.applied, failed: result.failed + result.unresolved };
}
