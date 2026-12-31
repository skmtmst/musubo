import { afterEach, expect, it, vi } from 'vitest';
import { getMusuboTenantBilling } from '@line-crm/db';
import { DEFAULT_MUSUBO_PRICE_SCHEDULE, jstDateOffset, musuboChargeDateEpoch } from '@line-crm/shared';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import type { WorkerBindings } from '../worker-bindings.js';
import { syncBillingInvoices } from './billing-invoices-sync.js';
import { deliverMusuboPaidNotice } from './musubo-paid-notification.js';
import { deliverMusuboTrialNotice } from './musubo-trial-notification.js';
import { sendPlainMail } from './plain-mail.js';
import { processMusuboBillingEvent } from './musubo-billing-webhook.js';
import { ensureMusuboCoreContract, ensureMusuboOptionsContract } from './musubo-core-subscription.js';
import { requestMusuboFinalLineEnd } from './musubo-final-line-end.js';
import { musuboInvoiceTitle } from './musubo-invoice-title.js';
import { quoteMusuboLineAddition } from './musubo-line-addition.js';
import { invoiceOptionsYen } from './musubo-contract-items.js';
import { reconcileMusuboRecurringPrices } from './musubo-recurring-prices.js';
import { sweepMusuboSuspendedHolds } from './musubo-suspended-hold.js';
import { stripeApi, type StripeInvoice, type StripeSubscription } from './stripe-api.js';

vi.mock('./plain-mail.js', () => ({ sendPlainMail: vi.fn(async () => undefined) }));
afterEach(() => vi.restoreAllMocks());

const tenantId = DEFAULT_TENANT_ID;

/** 決済サービスの代わり。項目は、頼んだ順とは逆に返す。 */
function setup(status = 'trialing', friends = 3_100) {
  const fixture = createTestD1();
  fixture.raw.prepare('UPDATE tenants SET stripe_customer_id=? WHERE id=?').run('cus_one', tenantId);
  const condition = { sourceConditionId: 'normal', sourceVersion: 1, internalName: '通常条件', appliedAt: '2026-11-09',
    trialPeriod: { unit: 'days', value: 30 }, lineBasicDiscountPercent: 0, discountEndsOn: null, schedule: DEFAULT_MUSUBO_PRICE_SCHEDULE };
  fixture.raw.prepare(`INSERT INTO musubo_tenant_billing (tenant_id,pricing_snapshot_json,pricing_selection_json,pricing_consented_at,
      billing_interval,status,first_line_activated_at,first_charge_date,created_at,updated_at)
    VALUES (?,?,?,'2026-11-09','month',?,'2026-11-09','2099-01-01','2026-11-09','2026-11-09')`)
    .run(tenantId, JSON.stringify(condition), JSON.stringify({ selection: { lineCount: 1, friendCountExcludingBlocked: 1_000 } }), status);
  fixture.raw.prepare(`INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret,tenant_id,is_active)
    VALUES ('line-one','line-one','LINE','token','secret',?,1)`).run(tenantId);
  fixture.raw.prepare(`INSERT INTO musubo_line_usage (line_account_id,tenant_id,status,activated_at,friend_count_excluding_blocked,
    friend_count_measured_on,updated_at) VALUES ('line-one',?,'active','2026-11-09',?,?,'2026-11-09')`).run(tenantId, friends, jstDateOffset(-1));
  let live: StripeSubscription | null = null;
  vi.spyOn(stripeApi, 'listCustomerSubscriptions').mockImplementation(async () => ({ data: live ? [live] : [], has_more: false }));
  const create = vi.spyOn(stripeApi, 'createMusuboSubscription').mockImplementation(async (_env, input) => {
    const item = (productId: string, amount: number) => ({ id: `si_${productId}`, price: { id: `price_${productId}`, product: productId,
      unit_amount: amount, currency: 'jpy', tax_behavior: 'inclusive', recurring: { interval: input.interval } } });
    live = { id: 'sub_one', status: 'trialing', customer: input.customerId, trial_end: musuboChargeDateEpoch(input.firstChargeDateJst),
      metadata: { tenant_id: input.tenantId, purpose: 'musubo_core', includes_options: '1' },
      items: { data: [item(input.options!.productId, input.options!.unitAmountYen), item(input.productId, input.unitAmountYen)] } };
    return live;
  });
  vi.spyOn(stripeApi, 'retrieveSubscription').mockImplementation(async () => structuredClone(live!));
  const update = vi.spyOn(stripeApi, 'updateMusuboRecurringAmount').mockImplementation(async (_env, input) => {
    live!.items.data.find((entry) => entry.id === input.itemId)!.price.unit_amount = input.amountYen;
    return structuredClone(live!);
  });
  const env = { DB: fixture.db, STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_PRODUCT_MUSUBO_CORE: 'prod_core',
    STRIPE_PRODUCT_MUSUBO_OPTIONS: 'prod_options' } as WorkerBindings;
  return { fixture, env, create, update, change: (value: Partial<StripeSubscription>) => { live = { ...live!, ...value }; return structuredClone(live); } };
}

it('月払いは1つの契約に2つの料金を入れ、何度動いても増やさない', async () => {
  const { fixture, env, create } = setup();
  expect(await ensureMusuboCoreContract(env, tenantId)).toBe('sub_one');
  expect(await ensureMusuboOptionsContract(env, tenantId)).toBe('sub_one');
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0]?.[1]).toMatchObject({ purpose: 'core', interval: 'month', unitAmountYen: 5_900,
    options: { productId: 'prod_options', unitAmountYen: 1_100 } });
  expect(fixture.raw.prepare('SELECT core_subscription_id AS core,options_subscription_id AS options FROM musubo_tenant_billing').get())
    .toEqual({ core: 'sub_one', options: 'sub_one' });
  // 保存だけ失敗した後の再試行は、作ってある契約を見つけて使う。
  fixture.raw.exec('UPDATE musubo_tenant_billing SET core_subscription_id=NULL,options_subscription_id=NULL');
  expect(await ensureMusuboCoreContract(env, tenantId)).toBe('sub_one');
  expect(create).toHaveBeenCalledTimes(1);
});

it('まとめる前の作りで途中まで作った契約は、作り直さず2つの契約で続ける', async () => {
  const { fixture, env, create, change } = setup();
  await ensureMusuboCoreContract(env, tenantId);
  const made = change({})!;
  change({ metadata: { tenant_id: tenantId, purpose: 'musubo_core' }, items: { data: [made.items.data[1]!] } });
  fixture.raw.exec('UPDATE musubo_tenant_billing SET core_subscription_id=NULL,options_subscription_id=NULL');
  expect(await ensureMusuboCoreContract(env, tenantId)).toBe('sub_one');
  expect(create).toHaveBeenCalledTimes(1);
  expect(fixture.raw.prepare('SELECT core_subscription_id AS core,options_subscription_id AS options FROM musubo_tenant_billing').get())
    .toEqual({ core: 'sub_one', options: null });
});

it('支払いの通知より先に請求の同期が保存しても、追加の料金の額を残す', async () => {
  const { fixture, env } = setup('active');
  await ensureMusuboCoreContract(env, tenantId);
  // 運営の会社は同期の対象外なので、別の会社へ移す。
  fixture.raw.exec("INSERT INTO tenants (id,name,stripe_customer_id,plan_key,plan_status) VALUES ('shop','店','cus_shop','musubo','active')");
  fixture.raw.exec("UPDATE musubo_tenant_billing SET tenant_id='shop'");
  vi.spyOn(stripeApi, 'listInvoices').mockResolvedValue({ has_more: false, data: [{ id: 'in_one', customer: 'cus_shop', subscription: 'sub_one', status: 'paid',
    currency: 'jpy', amount_due: 7_000, amount_paid: 7_000, created: 1_800_000_000, lines: { data: [
      { amount: 5_900, description: null, pricing: { price_details: { product: 'prod_core' } } },
      { amount: 1_100, description: null, pricing: { price_details: { product: 'prod_options' } } }] } }] } as never);
  await syncBillingInvoices(env as never, { since: new Date(0), tenantId: 'shop' });
  expect(fixture.raw.prepare('SELECT amount_paid,options_yen FROM billing_invoices').get()).toEqual({ amount_paid: 7_000, options_yen: 1_100 });
});

it('まとめた請求は、契約番号ではなく明細の商品で見分ける', () => {
  const products = { core: 'prod_core', options: 'prod_options' };
  const of = (...lines: Array<[string, number]>) => ({ lines: { data: lines.map(([product, amount]) => ({ amount, description: null, price: { product } })) } }) as never;
  // 解約の前や再開の途中の、いまの契約と違う請求。
  expect(invoiceOptionsYen(of(['prod_core', 5_900], ['prod_options', 1_100]), products, false)).toBe(1_100);
  // 2つに分かれた契約の請求には付けない。
  expect(invoiceOptionsYen(of(['prod_core', 5_900]), products, false)).toBeNull();
  expect(invoiceOptionsYen(of(['prod_options', 1_100]), products, false)).toBeNull();
  // 知らない商品や設定もれは、0円と決めずに待つ。
  expect(invoiceOptionsYen(of(['prod_core', 5_900], ['prod_other', 1_100]), products, true)).toBeNull();
  expect(invoiceOptionsYen(of(['prod_core', 5_900]), { core: 'prod_core' }, true)).toBeNull();
  expect(invoiceOptionsYen(of(['prod_core', 5_900]), products, true)).toBe(0);
});

it('支払えなかった後に払えた時も、古い通知や同じ通知が重なっても、支払い済みのまま1件で残す', async () => {
  const { fixture, env } = setup('active');
  await ensureMusuboCoreContract(env, tenantId);
  fixture.raw.exec("UPDATE musubo_tenant_billing SET first_charge_date='2026-12-09'");
  const at = musuboChargeDateEpoch('2026-12-09');
  const lines = { data: [{ amount: 5_900, description: null, price: { product: 'prod_core' } }, { amount: 1_100, description: null, price: { product: 'prod_options' } }] };
  const send = async (id: string, type: string, created: number, paid: number) => {
    fixture.raw.prepare("INSERT OR IGNORE INTO billing_events (id,type,tenant_id,summary) VALUES (?,?,?,'pending')").run(id, type, tenantId);
    const billing = (await getMusuboTenantBilling(fixture.db, tenantId))!;
    return processMusuboBillingEvent({ db: fixture.db, tenantId, customerId: 'cus_one', billing, products: { core: 'prod_core', options: 'prod_options' },
      event: { id, type, created, data: { object: { id: 'in_one', customer: 'cus_one', subscription: 'sub_one', status: paid ? 'paid' : 'open', currency: 'jpy',
        amount_due: 7_000, amount_paid: paid, billing_reason: 'subscription_cycle', created: at, lines } } } } as never);
  };
  await send('failed', 'invoice.payment_failed', at + 60, 0);
  expect((await getMusuboTenantBilling(fixture.db, tenantId))?.status).toBe('past_due');
  await send('paid', 'invoice.paid', at + 120, 7_000);
  await send('paid', 'invoice.paid', at + 120, 7_000);
  await send('late', 'invoice.payment_failed', at + 30, 0);
  expect(fixture.raw.prepare('SELECT status,amount_paid,options_yen FROM billing_invoices').all()).toEqual([{ status: 'paid', amount_paid: 7_000, options_yen: 1_100 }]);
  expect((await getMusuboTenantBilling(fixture.db, tenantId))?.status).toBe('active');
});

it('無料期間の知らせと入金の知らせは、2つの料金を合わせた額と内訳を書く', async () => {
  const { fixture, env, change } = setup();
  await ensureMusuboCoreContract(env, tenantId);
  Object.assign(env, { ADMIN_PUBLIC_URL: 'https://admin.example.com' });
  fixture.raw.exec("UPDATE tenants SET contact_email='owner@example.com'");
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-10T00:00:00+09:00') });
  try {
    fixture.raw.exec("UPDATE musubo_tenant_billing SET first_line_activated_at='2026-11-09T10:00:00+09:00',first_charge_date='2026-12-09'");
    vi.mocked(stripeApi.retrieveSubscription).mockImplementation(async () => {
      const value = change({})!;
      return { ...value, trial_end: musuboChargeDateEpoch('2026-12-09') };
    });
    expect(await deliverMusuboTrialNotice(env, tenantId, 'started')).toBe(true);
    expect(vi.mocked(sendPlainMail).mock.calls.at(-1)![1].body).toContain('7,000');
    fixture.raw.exec(`UPDATE musubo_tenant_billing SET status='active',next_monthly_charge_at='2027-01-09';
      INSERT INTO billing_invoices (id,tenant_id,subscription_id,status,amount_paid,amount_due,options_yen,period_start,period_end,paid_at,synced_at,created_at)
        VALUES ('in_one','${tenantId}','sub_one','paid',7000,7000,1100,'2026-12-09T00:00:00+09:00','2027-01-09T00:00:00+09:00','2026-12-09T01:00:00+09:00','2026-12-09','2026-12-09')`);
    vi.setSystemTime(new Date('2026-12-09T02:00:00+09:00'));
    expect(await deliverMusuboPaidNotice(env, 'in_one')).toBe(true);
    const body = vi.mocked(sendPlainMail).mock.calls.at(-1)![1].body;
    for (const text of ['LINE基本料金（1個）', '5,900', '友だちの追加', '1,100', '7,000']) expect(body).toContain(text);
  } finally { vi.useRealTimers(); }
});

it('友だちの数が変わった時は、追加の料金の項目だけを変える', async () => {
  const { fixture, env, update } = setup();
  await ensureMusuboCoreContract(env, tenantId);
  fixture.raw.exec('UPDATE musubo_line_usage SET friend_count_excluding_blocked=13001');
  expect(await reconcileMusuboRecurringPrices(env, tenantId)).toBe(true);
  expect(update).toHaveBeenCalledTimes(1);
  expect(update.mock.calls[0]?.[1]).toMatchObject({ subscriptionId: 'sub_one', itemId: 'si_prod_options', productId: 'prod_options', amountYen: 2_200 });
});

it('LINEの追加の見積もりは、2つの料金を取り違えない', async () => {
  const { env } = setup();
  await ensureMusuboCoreContract(env, tenantId);
  await expect(quoteMusuboLineAddition(env, tenantId)).resolves.toMatchObject({ recurringAfter: { coreYen: 13_800, optionsYen: 6_600 } });
});

it('1件の支払いで次の請求日まで進め、追加の料金の額を残す', async () => {
  const { fixture, env } = setup('active');
  await ensureMusuboCoreContract(env, tenantId);
  fixture.raw.exec("UPDATE musubo_tenant_billing SET first_charge_date='2026-12-09'");
  const billing = (await getMusuboTenantBilling(fixture.db, tenantId))!;
  const period = { start: musuboChargeDateEpoch('2026-12-09'), end: musuboChargeDateEpoch('2027-01-09') };
  const line = (product: string, amount: number) => ({ amount, description: null, period, price: { product, recurring: { interval: 'month' } } });
  const object = { id: 'in_one', customer: 'cus_one', subscription: 'sub_one', status: 'paid', currency: 'jpy', amount_due: 7_000, amount_paid: 7_000,
    billing_reason: 'subscription_cycle', created: period.start, lines: { data: [line('prod_options', 1_100), line('prod_core', 5_900)] } };
  fixture.raw.prepare("INSERT INTO billing_events (id,type,tenant_id,summary) VALUES ('evt','invoice.paid',?,'pending')").run(tenantId);
  expect(await processMusuboBillingEvent({ db: fixture.db, tenantId, customerId: 'cus_one', billing, products: { core: 'prod_core', options: 'prod_options' },
    event: { id: 'evt', type: 'invoice.paid', created: period.start + 60, data: { object } } })).toBe('completed');
  expect(fixture.raw.prepare('SELECT amount_paid,options_yen FROM billing_invoices').get()).toEqual({ amount_paid: 7_000, options_yen: 1_100 });
  expect(await getMusuboTenantBilling(fixture.db, tenantId)).toMatchObject({ status: 'active', next_monthly_charge_at: '2027-01-09' });
  expect(musuboInvoiceTitle(object as unknown as StripeInvoice, billing)).toBe('利用料（12月9日〜1月8日）');
});

it('止めていた契約は、2つの料金をまとめて1回だけ始め直す', async () => {
  const { fixture, env, change } = setup('active');
  await ensureMusuboCoreContract(env, tenantId);
  change({ status: 'active', pause_collection: { behavior: 'void' }, current_period_start: 1, current_period_end: musuboChargeDateEpoch('2026-12-09') });
  fixture.raw.exec(`INSERT INTO billing_events (id,type,tenant_id,summary) VALUES ('musubo-hold:${tenantId}','musubo.hold','${tenantId}','held');
    INSERT INTO billing_invoices (id,tenant_id,subscription_id,status,amount_paid,amount_due,period_start,period_end,synced_at,created_at)
      VALUES ('in_old','${tenantId}','sub_one','paid',7000,7000,'2026-11-09','2026-12-09T00:00:00+09:00','2026-11-09','2026-11-09')`);
  const restart = vi.spyOn(stripeApi, 'restartMusuboCollection').mockImplementation(async () =>
    change({ pause_collection: null, current_period_end: musuboChargeDateEpoch('2027-03-01') })!);
  const release = vi.spyOn(stripeApi, 'setMusuboCollectionPaused');
  expect(await sweepMusuboSuspendedHolds(env, new Date('2027-02-01T00:10:00+09:00'))).toMatchObject({ released: 1, failed: 0 });
  expect(restart).toHaveBeenCalledTimes(1);
  expect(release).not.toHaveBeenCalled();
  expect(await getMusuboTenantBilling(fixture.db, tenantId)).toMatchObject({ next_monthly_charge_at: '2027-03-01' });
});

it('解約は、1つの契約を1回だけ取り消す', async () => {
  const { fixture, env, change } = setup();
  await ensureMusuboCoreContract(env, tenantId);
  const cancel = vi.spyOn(stripeApi, 'cancelMusuboSubscription').mockImplementation(async () => change({ status: 'canceled' })!);
  expect(await requestMusuboFinalLineEnd(env, tenantId, 'now', '2026-12-01T00:00:00.000Z')).toBe('ended');
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(fixture.raw.prepare('SELECT status FROM musubo_tenant_billing').get()).toEqual({ status: 'ended' });
});
