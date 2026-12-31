import { DEFAULT_MUSUBO_PRICE_SCHEDULE } from '@line-crm/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { WorkerBindings } from '../worker-bindings.js';

const mail = vi.hoisted(() => ({ send: vi.fn(async (_env: unknown, _message: { to: string; subject: string; body: string }) => {}) }));
vi.mock('./plain-mail.js', () => ({ sendPlainMail: mail.send }));

import { getBillingPaymentFailure } from './billing-payment-failure.js';
import { replayMusuboBillingEvents, sweepMissedMusuboBillingEvents } from './musubo-billing-events.js';
import { payMusuboUnpaidInvoices } from './musubo-pay-now.js';
import { deliverMusuboPaidNotice, sweepMusuboPaidNotices } from './musubo-paid-notification.js';
import { StripeApiError, stripeApi, type StripeEvent, type StripeInvoice } from './stripe-api.js';

const at = (value: string) => Date.parse(value) / 1000;
const NOW = new Date('2027-05-29T03:00:00Z');
let fixture: SqliteD1;
let env: WorkerBindings;
const invoice = (id: string, subscription: string, patch: Partial<StripeInvoice> = {}): StripeInvoice => ({
  id, number: id, status: 'open', amount_due: 5900, amount_paid: 0, amount_remaining: 5900, currency: 'jpy',
  created: at('2027-05-28T00:00:00Z'), customer: 'cus_1', subscription, charge: null, period_start: null, period_end: null,
  hosted_invoice_url: `https://invoice.stripe.com/i/${id}`, invoice_pdf: null, billing_reason: 'subscription_cycle',
  lines: { data: [{ description: null, period: { start: at('2027-05-27T15:00:00Z'), end: at('2027-06-27T15:00:00Z') } }] }, ...patch });
const paid = (value: StripeInvoice): StripeInvoice => ({ ...value, status: 'paid', amount_paid: value.amount_due,
  status_transitions: { paid_at: at('2027-05-29T02:59:00Z') } });
const event = (id: string, type: string, object: object, created = at('2027-05-28T01:00:00Z')): StripeEvent => ({
  id, type, created, data: { object: object as Record<string, unknown> } });
const status = () => fixture.raw.prepare('SELECT status FROM musubo_tenant_billing').get();

beforeEach(() => {
  fixture = createTestD1();
  mail.send.mockClear();
  fixture.raw.prepare(`UPDATE tenants SET plan_key='musubo',stripe_customer_id='cus_1',contact_email='owner@example.test' WHERE id=?`).run(DEFAULT_TENANT_ID);
  fixture.raw.prepare(`INSERT INTO musubo_tenant_billing
    (tenant_id,pricing_snapshot_json,billing_interval,status,first_line_activated_at,first_charge_date,
      core_subscription_id,options_subscription_id,next_monthly_charge_at,created_at,updated_at)
    VALUES (?,?,'month','active','2026-12-29','2027-01-28','sub_core','sub_options','2027-05-28','2026-12-29','2026-12-29')`)
    .run(DEFAULT_TENANT_ID, JSON.stringify({ lineBasicDiscountPercent: 0, discountEndsOn: null, schedule: DEFAULT_MUSUBO_PRICE_SCHEDULE }));
  fixture.raw.prepare(`INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret,tenant_id)
    VALUES ('line-1','line-1','LINE','token','secret',?)`).run(DEFAULT_TENANT_ID);
  fixture.raw.prepare(`INSERT INTO musubo_line_usage (line_account_id,tenant_id,status,activated_at,friend_count_excluding_blocked,updated_at)
    VALUES ('line-1',?,'active','2026-12-29',100,'2027-05-28')`).run(DEFAULT_TENANT_ID);
  env = { DB: fixture.db, STRIPE_SECRET_KEY: 'sk_test_x', ADMIN_PUBLIC_URL: 'https://admin.example.test' } as WorkerBindings;
});
afterEach(() => { vi.restoreAllMocks(); fixture.raw.close(); });

const events = (list: StripeEvent[]) => vi.spyOn(stripeApi, 'listEvents').mockResolvedValue({ data: [...list].reverse(), has_more: false });

describe('届かなかった通知の読み直し', () => {
  it('受け取れなかった失敗と入金を起きた順に通し、もう一度動いても変わらない', async () => {
    const core = invoice('in_core', 'sub_core');
    const list = events([event('evt_1', 'invoice.payment_failed', core)]);
    expect(await replayMusuboBillingEvents(env, { since: new Date(0) })).toEqual({ applied: 1, unresolved: 0, failed: 0 });
    expect(status()).toEqual({ status: 'past_due' });
    // 7日は、支払えなかった時から数える。
    expect((await getBillingPaymentFailure(fixture.db, { id: DEFAULT_TENANT_ID, plan_status: 'past_due', stripe_subscription_id: 'sub_core' }, NOW))
      ?.graceDeadlineAt).toBe('2027-06-04T01:00:00.000Z');
    list.mockResolvedValue({ data: [event('evt_2', 'invoice.paid', paid(core), at('2027-05-29T02:59:00Z')), event('evt_1', 'invoice.payment_failed', core)], has_more: false });
    expect(await replayMusuboBillingEvents(env, { since: new Date(0) })).toMatchObject({ applied: 1 });
    expect(status()).toEqual({ status: 'active' });
    expect(await replayMusuboBillingEvents(env, { since: new Date(0) })).toEqual({ applied: 0, unresolved: 0, failed: 0 });
  });

  it('30分に1回だけ動き、よその会社の通知には触らない', async () => {
    const list = events([event('evt_other', 'invoice.payment_failed', invoice('in_other', 'sub_core', { customer: 'cus_other' }))]);
    expect(await sweepMissedMusuboBillingEvents(env, NOW)).toEqual({ applied: 0, failed: 0 });
    expect(await sweepMissedMusuboBillingEvents(env, new Date(NOW.getTime() + 60_000))).toBeNull();
    expect(list).toHaveBeenCalledTimes(1);
    expect(fixture.raw.prepare('SELECT COUNT(*) AS n FROM billing_events').get()).toEqual({ n: 0 });
  });
});

describe('その場の支払い', () => {
  const core = invoice('in_core', 'sub_core');
  const options = invoice('in_options', 'sub_options', { amount_due: 5500, created: at('2027-05-28T00:10:00Z') });
  beforeEach(async () => {
    events([event('evt_1', 'invoice.payment_failed', core), event('evt_2', 'invoice.payment_failed', options)]);
    await replayMusuboBillingEvents(env, { since: new Date(0) });
    vi.spyOn(stripeApi, 'listInvoices').mockResolvedValue({ data: [options, invoice('in_else', 'sub_else'), core], has_more: false });
  });

  it('画面に出した合計と違う時や、画面に無い未払いがある時は、支払わずに読み直してもらう', async () => {
    const pay = vi.spyOn(stripeApi, 'payInvoice');
    expect(await payMusuboUnpaidInvoices(env, DEFAULT_TENANT_ID, 5900, NOW)).toEqual({ state: 'changed', url: null });
    vi.mocked(stripeApi.listInvoices).mockResolvedValue({ data: [options, core, invoice('in_new', 'sub_options', { amount_due: 300 })], has_more: false });
    expect(await payMusuboUnpaidInvoices(env, DEFAULT_TENANT_ID, 11_400, NOW)).toEqual({ state: 'changed', url: null });
    expect(pay).not.toHaveBeenCalled();
  });

  it('自分の契約の未払いだけを古い順に支払い、全部済んだら元に戻す', async () => {
    const pay = vi.spyOn(stripeApi, 'payInvoice').mockImplementation(async (_env, id) => paid(id === 'in_core' ? core : options));
    events([event('evt_3', 'invoice.paid', paid(core), at('2027-05-29T02:59:00Z')), event('evt_4', 'invoice.paid', paid(options), at('2027-05-29T02:59:30Z'))]);
    expect(await payMusuboUnpaidInvoices(env, DEFAULT_TENANT_ID, 11_400, NOW)).toEqual({ state: 'paid', url: null });
    expect(pay.mock.calls.map((call) => call[1])).toEqual(['in_core', 'in_options']);
    expect(status()).toEqual({ status: 'active' });
  });

  it('1件だけ払えた時は、止まったままにする', async () => {
    vi.spyOn(stripeApi, 'payInvoice').mockImplementation(async (_env, id) => {
      if (id === 'in_core') return paid(core);
      throw new StripeApiError(402, 'declined', 'card_declined');
    });
    vi.spyOn(stripeApi, 'retrieveInvoice').mockResolvedValue(options);
    expect(await payMusuboUnpaidInvoices(env, DEFAULT_TENANT_ID, 11_400, NOW)).toEqual({ state: 'declined', url: null, paidSome: true });
    expect(status()).toEqual({ status: 'past_due' });
  });

  it('本人確認が要る時はその画面を返し、結果が分からない時はもう一度押させない', async () => {
    vi.spyOn(stripeApi, 'retrieveInvoice').mockResolvedValue(core);
    const pay = vi.spyOn(stripeApi, 'payInvoice').mockRejectedValue(new StripeApiError(402, 'action', 'invoice_payment_intent_requires_action'));
    expect(await payMusuboUnpaidInvoices(env, DEFAULT_TENANT_ID, 11_400, NOW)).toEqual({ state: 'action', url: 'https://invoice.stripe.com/i/in_core' });
    pay.mockRejectedValue(new StripeApiError(502, 'timeout', 'network_unreachable', true));
    expect(await payMusuboUnpaidInvoices(env, DEFAULT_TENANT_ID, 11_400, NOW)).toEqual({ state: 'checking', url: null });
  });

  it('払えたのに記録がまだの時は「確かめています」にする', async () => {
    vi.spyOn(stripeApi, 'payInvoice').mockImplementation(async (_env, id) => paid(id === 'in_core' ? core : options));
    events([]);
    expect(await payMusuboUnpaidInvoices(env, DEFAULT_TENANT_ID, 11_400, NOW)).toEqual({ state: 'checking', url: null });
  });
});

describe('払えた時のメール', () => {
  beforeEach(() => {
    fixture.raw.prepare("INSERT INTO platform_settings(key,value) VALUES('billing_invoices_periods_synced_at','2027-01-01T00:00:00.000Z')").run();
  });

  it('請求1件に1回だけ、内訳と次の請求を書いて送る', async () => {
    vi.spyOn(stripeApi, 'retrieveDefaultCard').mockResolvedValue({ brand: 'visa', last4: '4242', expMonth: 8, expYear: 2029 });
    events([event('evt_1', 'invoice.paid', paid(invoice('in_core', 'sub_core')), at('2027-05-29T02:59:00Z'))]);
    await replayMusuboBillingEvents(env, { since: new Date(0) });
    expect(await sweepMusuboPaidNotices(env, NOW)).toEqual({ checked: 1, failed: 0 });
    expect(await sweepMusuboPaidNotices(env, NOW)).toEqual({ checked: 0, failed: 0 });
    expect(await deliverMusuboPaidNotice(env, 'in_core')).toBe(true);
    expect(mail.send).toHaveBeenCalledTimes(1);
    const body = mail.send.mock.calls[0]![1].body;
    expect(body).toContain('LINE基本料金（1個）');
    expect(body).toContain('Visa •••• 4242');
    expect(body).toContain('うち消費税');
    expect(body).toContain('5月28日');
    expect(body).toContain('6月27日');
  });

  it('0円の請求と、3日より前の入金には送らない', async () => {
    events([event('evt_0', 'invoice.paid', paid(invoice('in_zero', 'sub_core', { amount_due: 0 }))),
      event('evt_1', 'invoice.paid', paid(invoice('in_core', 'sub_core')))]);
    await replayMusuboBillingEvents(env, { since: new Date(0) });
    expect(await sweepMusuboPaidNotices(env, new Date('2027-06-02T00:00:00Z'))).toEqual({ checked: 0, failed: 0 });
    expect(await deliverMusuboPaidNotice(env, 'in_zero')).toBe(false);
  });
});
