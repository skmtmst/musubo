import { afterEach, expect, it, vi } from 'vitest';
import { getMusuboTenantBilling, type TenantBilling } from '@line-crm/db';
import { DEFAULT_MUSUBO_PRICE_SCHEDULE, jstDateOffset } from '@line-crm/shared';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import type { WorkerBindings } from '../worker-bindings.js';
import { resolveTenantEntitlements } from './billing-plans.js';
import { processMusuboBillingEvent } from './musubo-billing-webhook.js';
import { musuboBillingOverview } from './musubo-billing-overview.js';
import { getMusuboFinalLineEnd } from './musubo-final-line-end.js';
import { quoteMusuboLineAddition } from './musubo-line-addition.js';
import { getMusuboLineResumptionReview } from './musubo-line-resumption-review.js';
import { reconcileMusuboRecurringPrices } from './musubo-recurring-prices.js';
import { stripeApi, type StripeSubscription } from './stripe-api.js';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const tenantId = DEFAULT_TENANT_ID;
const epoch = (dateJst: string) => Date.parse(`${dateJst}T00:00:00+09:00`) / 1000;

function contract(input: { interval?: 'month' | 'year'; status?: string; discount?: number; discountEndsOn?: string | null; core: number; periodEnd: string; periodStart: string }) {
  const { db, raw } = createTestD1();
  const interval = input.interval ?? 'month';
  raw.prepare('UPDATE tenants SET stripe_customer_id=? WHERE id=?').run('cus_test', tenantId);
  raw.prepare(`INSERT INTO musubo_tenant_billing
    (tenant_id,pricing_snapshot_json,billing_interval,status,first_line_activated_at,trial_last_free_date,
      first_charge_date,core_subscription_id,options_subscription_id,created_at,updated_at)
    VALUES (?,?,?,?,'2026-11-09','2026-12-08','2026-12-09','sub_core','sub_options','2026-11-09','2026-11-09')`)
    .run(tenantId, JSON.stringify({ sourceConditionId: 'c', sourceVersion: 1, internalName: '条件', appliedAt: '2026-11-09',
      trialPeriod: { unit: 'days', value: 30 }, lineBasicDiscountPercent: input.discount ?? 0, discountEndsOn: input.discountEndsOn ?? null,
      schedule: DEFAULT_MUSUBO_PRICE_SCHEDULE }), interval, input.status ?? 'active');
  raw.prepare("INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret,tenant_id,is_active) VALUES ('line-one','line-one','店舗LINE','token','secret',?,1)").run(tenantId);
  raw.prepare(`INSERT INTO musubo_line_usage (line_account_id,tenant_id,status,activated_at,friend_count_excluding_blocked,friend_count_measured_on,updated_at)
    VALUES ('line-one',?,'active','2026-11-09',1000,?,'2026-11-09')`).run(tenantId, jstDateOffset(-1));
  const amounts: Record<string, number> = { sub_core: input.core, sub_options: 0 };
  const subscription = (id: string): StripeSubscription => ({ id, status: 'active', customer: 'cus_test',
    current_period_start: epoch(input.periodStart), current_period_end: epoch(id === 'sub_core' ? input.periodEnd : '2027-01-09'),
    metadata: { tenant_id: tenantId, purpose: id === 'sub_core' ? 'musubo_core' : 'musubo_options' },
    items: { data: [{ id: `si_${id}`, price: { id: `price_${id}`, product: id === 'sub_core' ? 'prod_core' : 'prod_options',
      unit_amount: amounts[id]!, currency: 'jpy', recurring: { interval: id === 'sub_core' ? interval : 'month' } } }] } });
  vi.spyOn(stripeApi, 'retrieveSubscription').mockImplementation(async (_env, id) => subscription(id));
  vi.spyOn(stripeApi, 'updateMusuboRecurringAmount').mockImplementation(async (_env, change) => {
    amounts[change.subscriptionId] = change.amountYen;
    return subscription(change.subscriptionId);
  });
  const env = { DB: db, STRIPE_PRODUCT_MUSUBO_CORE: 'prod_core', STRIPE_PRODUCT_MUSUBO_OPTIONS: 'prod_options' } as WorkerBindings;
  /** What Stripe sends for a renewal: the invoice's own period is the one that just ended. */
  const paid = async (id: string, subscriptionId: string, amount: number, start: string, end: string) => {
    raw.prepare("INSERT INTO billing_events (id,type,tenant_id,summary) VALUES (?,'invoice.paid',?,'pending')").run(id, tenantId);
    return processMusuboBillingEvent({ db, tenantId, customerId: 'cus_test', billing: (await getMusuboTenantBilling(db, tenantId))!,
      event: { id, type: 'invoice.paid', created: epoch(start) + 3_900, data: { object: { id: `in_${id}`, customer: 'cus_test', subscription: subscriptionId,
        amount_due: amount, amount_paid: amount, currency: 'jpy', billing_reason: 'subscription_cycle', created: epoch(start),
        period_start: epoch('2026-11-09'), period_end: epoch(start), lines: { data: [{ period: { start: epoch(start), end: epoch(end) } }] } } } } });
  };
  return { db, raw, env, amounts, paid };
}

it('after the first charge the next charge date is one period ahead, so the contract can be ended on schedule', async () => {
  const { db, env, paid } = contract({ status: 'trialing', core: 5_900, periodStart: '2026-12-09', periodEnd: '2027-01-09' });
  expect(await paid('core', 'sub_core', 5_900, '2026-12-09', '2027-01-09')).toBe('completed');
  await paid('options', 'sub_options', 1_100, '2026-12-09', '2027-01-09');
  expect(await getMusuboTenantBilling(db, tenantId)).toMatchObject({ status: 'active', next_monthly_charge_at: '2027-01-09' });
  expect(await getMusuboFinalLineEnd(env, tenantId, '2026-12-20T00:00:00Z')).toMatchObject({ phase: 'choose', lastUsableDateJst: '2027-01-08' });
});

it('a store that stops and comes back inside a paid period is not charged again', async () => {
  const { db, raw, paid } = contract({ status: 'trialing', core: 5_900, periodStart: '2026-12-09', periodEnd: '2027-01-09' });
  await paid('core', 'sub_core', 5_900, '2026-12-09', '2027-01-09');
  raw.exec("UPDATE musubo_tenant_billing SET status='ended',ended_at='2026-12-20'; UPDATE musubo_line_usage SET status='ended',ended_at='2026-12-20'");
  expect(await getMusuboLineResumptionReview(db, tenantId, new Date('2026-12-25T00:00:00+09:00')))
    .toMatchObject({ kind: 'monthly_paid', nextLineBaseYen: 5_900 });
});

it('returns to the full price for the first charge after the discount ends, and repairs a wrong saved date', async () => {
  // The discount ends on 12/31. The charge on 1/9 is the first one after it.
  const { db, raw, env, amounts } = contract({ discount: 50, discountEndsOn: '2026-12-31', core: 2_950, periodStart: '2026-12-09', periodEnd: '2027-01-09' });
  raw.exec("UPDATE musubo_tenant_billing SET next_monthly_charge_at='2026-12-09'");
  expect(await reconcileMusuboRecurringPrices(env, tenantId)).toBe(true);
  expect(amounts.sub_core).toBe(5_900);
  expect((await getMusuboTenantBilling(db, tenantId))?.next_monthly_charge_at).toBe('2027-01-09');
});

it('a LINE can be added while the discount still runs but the next charge is already at the full price', async () => {
  const { env, amounts } = contract({ discount: 50, discountEndsOn: '2026-12-31', core: 2_950, periodStart: '2026-12-09', periodEnd: '2027-01-09' });
  await reconcileMusuboRecurringPrices(env, tenantId);
  expect(amounts.sub_core).toBe(5_900);
  const quote = await quoteMusuboLineAddition(env, tenantId, new Date('2026-12-20T00:00:00+09:00'));
  // Today's part is discounted: (7,900 / 2) x 20/31 + headquarters 5,500 x 20/31.
  expect(quote.price.dueNowYen).toBe(2_548 + 3_548);
  expect(quote.recurringAfter.coreYen).toBe(13_800);
});

it('an annual contract is not reported as reconciled at an unrelated price', async () => {
  const { env } = contract({ interval: 'year', core: 1, periodStart: '2026-12-09', periodEnd: '2027-12-09' });
  await expect(quoteMusuboLineAddition(env, tenantId, new Date('2026-12-20T00:00:00+09:00'))).rejects.toThrow('must be reconciled');
});

it('keeps sending while the first payment is being collected, then stops if no result arrives within a day', async () => {
  const { db } = contract({ status: 'trialing', core: 5_900, periodStart: '2026-12-09', periodEnd: '2027-01-09' });
  const at = async (time: string) => resolveTenantEntitlements(db, { id: tenantId, plan_key: 'musubo' } as TenantBilling, { now: new Date(time) });
  expect(await at('2026-12-08T23:59:00+09:00')).toMatchObject({ canSend: true, trialDaysLeft: 1 });
  expect(await at('2026-12-09T00:30:00+09:00')).toMatchObject({ canSend: true, trialDaysLeft: null });
  expect(await at('2026-12-10T00:00:00+09:00')).toMatchObject({ canSend: false, state: 'trial_expired' });
});

it('writes the next charge as a later day even when the other invoice of the same day is not recorded yet', async () => {
  const { db, paid } = contract({ status: 'trialing', core: 5_900, periodStart: '2026-12-09', periodEnd: '2027-01-09' });
  await paid('options', 'sub_options', 1_100, '2026-12-09', '2027-01-09');
  const billing = (await getMusuboTenantBilling(db, tenantId))!;
  expect((await musuboBillingOverview(db, tenantId, billing, '2026-12-10')).nextCharge?.date).toBe('2027-01-09');
});

it('uses a new idempotency key when the amount returns to an earlier value on the same charge date', async () => {
  const { raw, env, amounts } = contract({ core: 5_900, periodStart: '2026-12-09', periodEnd: '2027-01-09' });
  const keys: string[] = [];
  const answers = new Map<string, StripeSubscription>();
  let price = 0;
  const update = vi.mocked(stripeApi.updateMusuboRecurringAmount).getMockImplementation()!;
  const retrieve = vi.mocked(stripeApi.retrieveSubscription).getMockImplementation()!;
  const priced = (subscription: StripeSubscription) => {
    subscription.items.data[0]!.price.id = `price_${subscription.id}_${price}`;
    return subscription;
  };
  vi.mocked(stripeApi.retrieveSubscription).mockImplementation(async (...args) => priced(await retrieve(...args)));
  // The provider replays the first answer for a repeated key instead of applying the change again.
  vi.mocked(stripeApi.updateMusuboRecurringAmount).mockImplementation(async (...args) => {
    keys.push(args[1].idempotencyKey);
    const replay = answers.get(args[1].idempotencyKey);
    if (replay) return replay;
    price += 1;
    const answer = priced(await update(...args));
    answers.set(args[1].idempotencyKey, answer);
    return answer;
  });
  for (const friends of [3_500, 1_000, 3_500]) {
    raw.prepare('UPDATE musubo_line_usage SET friend_count_excluding_blocked=?').run(friends);
    await reconcileMusuboRecurringPrices(env, tenantId);
    expect(amounts.sub_options).toBe(friends > 3_000 ? 1_100 : 0);
  }
  expect(new Set(keys).size).toBe(3);
});

it('returns to active when the last unpaid invoice is voided', async () => {
  const { db, raw } = contract({ core: 5_900, periodStart: '2026-12-09', periodEnd: '2027-01-09' });
  raw.exec("UPDATE musubo_tenant_billing SET status='past_due'");
  const send = async (id: string, type: string, invoiceId: string, amountPaid = 0) => {
    raw.prepare("INSERT INTO billing_events (id,type,tenant_id,summary) VALUES (?,?,?,'pending')").run(id, type, tenantId);
    return processMusuboBillingEvent({ db, tenantId, customerId: 'cus_test', billing: (await getMusuboTenantBilling(db, tenantId))!,
      event: { id, type, created: epoch('2026-12-10'), data: { object: { id: invoiceId, customer: 'cus_test', subscription: 'sub_core',
        amount_due: 5_900, amount_paid: amountPaid, currency: 'jpy', created: epoch('2026-12-09') } } } });
  };
  await send('f1', 'invoice.payment_failed', 'in_1');
  await send('f2', 'invoice.payment_failed', 'in_2');
  await send('v1', 'invoice.voided', 'in_1');
  expect((await getMusuboTenantBilling(db, tenantId))?.status).toBe('past_due');
  await send('v2', 'invoice.voided', 'in_2');
  expect((await getMusuboTenantBilling(db, tenantId))?.status).toBe('active');
});
