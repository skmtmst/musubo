import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getMusuboTenantBilling } from '@line-crm/db';
import { DEFAULT_MUSUBO_PRICE_SCHEDULE, musuboChargeDateEpoch } from '@line-crm/shared';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import type { WorkerBindings } from '../worker-bindings.js';
import { sweepMusuboContracts } from './musubo-core-subscription.js';
import { musuboBillingOverview } from './musubo-billing-overview.js';
import { deliverMusuboTrialNotice } from './musubo-trial-notification.js';
import { stripeApi, type MusuboSubscriptionInput, type StripeSubscription } from './stripe-api.js';

beforeEach(() => { vi.useFakeTimers({ now: new Date('2027-01-20T14:30:00+09:00'), toFake: ['Date'] }); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

const condition = JSON.stringify({ sourceConditionId: 'normal', sourceVersion: 1, internalName: '通常条件',
  appliedAt: '2026-12-16', trialPeriod: { unit: 'days', value: 30 }, lineBasicDiscountPercent: 0, schedule: DEFAULT_MUSUBO_PRICE_SCHEDULE });

/** 無料の期間が 1/14 に終わり、最初の請求日が 1/15 の会社。 */
function setup(interval: 'month' | 'year', card: string | null) {
  const f = createTestD1();
  f.raw.prepare("INSERT INTO tenants (id,name,stripe_customer_id) VALUES ('late','late','cus_late')").run();
  f.raw.prepare(`INSERT INTO musubo_tenant_billing (tenant_id,pricing_snapshot_json,pricing_selection_json,pricing_consented_at,
    billing_interval,status,first_line_activated_at,trial_last_free_date,first_charge_date,created_at,updated_at)
    VALUES ('late',?,'{}','2026-12-16',?,'trialing','2026-12-16T10:00:00+09:00','2027-01-14','2027-01-15','2026-12-16','2026-12-16')`).run(condition, interval);
  f.raw.prepare(`INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret,tenant_id,is_active)
    VALUES ('line-late','line-late','late','token','secret','late',1)`).run();
  f.raw.prepare(`INSERT INTO musubo_line_usage (line_account_id,tenant_id,status,activated_at,friend_count_excluding_blocked,friend_count_measured_on,updated_at)
    VALUES ('line-late','late','active','2026-12-16',10,'2027-01-19','2027-01-19')`).run();
  const live: StripeSubscription[] = [];
  const customer = { id: 'cus_late', invoice_settings: { default_payment_method: card } };
  vi.spyOn(stripeApi, 'retrieveCustomer').mockImplementation(async () => customer as never);
  vi.spyOn(stripeApi, 'listCustomerSubscriptions').mockImplementation(async () => ({ data: [...live], has_more: false }));
  const create = vi.spyOn(stripeApi, 'createMusuboSubscription').mockImplementation(async (_env, input: MusuboSubscriptionInput) => {
    const item = (product: string, unit_amount: number) => ({ id: `si_${product}`, price: { id: `price_${product}`, product,
      unit_amount, currency: 'jpy', tax_behavior: 'inclusive', recurring: { interval: input.interval } } });
    live.push({ id: `sub_${input.purpose}`, status: 'trialing', customer: input.customerId, trial_end: musuboChargeDateEpoch(input.firstChargeDateJst),
      metadata: { tenant_id: input.tenantId, purpose: `musubo_${input.purpose}`, ...(input.options ? { includes_options: '1' } : {}) },
      items: { data: [item(input.productId, input.unitAmountYen), ...(input.options ? [item(input.options.productId, input.options.unitAmountYen)] : [])] } } as StripeSubscription);
    return live.at(-1)!;
  });
  const env = { DB: f.db, STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_PRODUCT_MUSUBO_CORE: 'prod_core', STRIPE_PRODUCT_MUSUBO_OPTIONS: 'prod_options' } as WorkerBindings;
  return { f, env, create, customer, row: async () => (await getMusuboTenantBilling(f.db, 'late'))! };
}

it.each(['month', 'year'] as const)('請求日を過ぎてからカードを登録した会社は、次の日を最初の請求日にして契約を作る（%s）', async (interval) => {
  const { f, env, create, row } = setup(interval, 'pm_late');
  expect(await sweepMusuboContracts(env)).toEqual({ attempted: 1, failed: 0 });
  for (const [, input] of create.mock.calls) expect(input.firstChargeDateJst).toBe('2027-01-21');
  expect(create).toHaveBeenCalledTimes(interval === 'year' ? 2 : 1);
  const saved = await row();
  expect(saved).toMatchObject({ status: 'trialing', first_charge_date: '2027-01-21', trial_last_free_date: '2027-01-20', core_subscription_id: 'sub_core' });
  expect(saved.options_subscription_id).toBe(interval === 'year' ? 'sub_options' : 'sub_core');
  expect(await deliverMusuboTrialNotice(env, 'late', 'ending')).toBe(false);
  f.raw.close();
});

it('カードの登録がまだの間は契約を作らず、失敗にも数えない。登録した後の回で作る', async () => {
  const { f, env, create, customer, row } = setup('month', null);
  expect(await sweepMusuboContracts(env)).toEqual({ attempted: 1, failed: 0 });
  expect(create).not.toHaveBeenCalled();
  expect(await row()).toMatchObject({ first_charge_date: '2027-01-15', core_subscription_id: null });
  customer.invoice_settings.default_payment_method = 'pm_late';
  await sweepMusuboContracts(env);
  expect((await row()).core_subscription_id).toBe('sub_core');
  f.raw.close();
});

it('契約を作った返事が届かず日付が変わっても、2つ目の契約を作らず、作った契約の請求日を使う', async () => {
  const { f, env, create, row } = setup('month', 'pm_late');
  const made = create.getMockImplementation()!;
  create.mockImplementationOnce(async (...args) => { await made(...args); throw new Error('no response'); });
  expect(await sweepMusuboContracts(env)).toEqual({ attempted: 1, failed: 1 });
  vi.setSystemTime(new Date('2027-01-21T09:00:00+09:00'));
  expect(await sweepMusuboContracts(env)).toEqual({ attempted: 1, failed: 0 });
  expect(create).toHaveBeenCalledTimes(1);
  expect(await row()).toMatchObject({ first_charge_date: '2027-01-21', trial_last_free_date: '2027-01-20', core_subscription_id: 'sub_core' });
  f.raw.close();
});

it('年払いで毎月の分だけ作れないまま日付が変わっても、次の回で作れる', async () => {
  const { f, env, create, row } = setup('year', 'pm_late');
  const made = create.getMockImplementation()!;
  create.mockImplementation(async (...args) => {
    if (args[1].purpose === 'options' && Date.now() < Date.parse('2027-01-21T00:00:00+09:00')) throw new Error('provider unavailable');
    return made(...args);
  });
  expect(await sweepMusuboContracts(env)).toEqual({ attempted: 1, failed: 1 });
  expect(await row()).toMatchObject({ core_subscription_id: 'sub_core', options_subscription_id: null });
  vi.setSystemTime(new Date('2027-01-21T09:00:00+09:00'));
  expect(await sweepMusuboContracts(env)).toEqual({ attempted: 1, failed: 0 });
  expect(await row()).toMatchObject({ first_charge_date: '2027-01-21', options_subscription_id: 'sub_options' });
  expect(create.mock.calls.at(-1)![1]).toMatchObject({ purpose: 'options', firstChargeDateJst: '2027-01-22' });
  f.raw.close();
});

it('年払いで友だちの数を確かめられない間は、年の料金の契約も作らない', async () => {
  const { f, env, create } = setup('year', 'pm_late');
  f.raw.prepare('UPDATE musubo_line_usage SET friend_count_excluding_blocked=NULL').run();
  expect(await sweepMusuboContracts(env)).toEqual({ attempted: 1, failed: 1 });
  expect(create).not.toHaveBeenCalled();
  f.raw.close();
});

it.each(['2027-01-20T23:52:00+09:00', '2027-01-21T00:08:00+09:00'])('日付が変わる前後は作らず、失敗にも数えない（%s）', async (at) => {
  const { f, env, create } = setup('month', 'pm_late');
  vi.setSystemTime(new Date(at));
  expect(await sweepMusuboContracts(env)).toEqual({ attempted: 1, failed: 0 });
  expect(create).not.toHaveBeenCalled();
  f.raw.close();
});

it('カードの登録前に請求の画面へ出す最初の請求日は、登録した次の日と同じ', async () => {
  const { f, row } = setup('month', null);
  const overview = await musuboBillingOverview(f.db, 'late', await row());
  expect(overview.nextCharge?.date).toBe('2027-01-21');
  f.raw.close();
});
