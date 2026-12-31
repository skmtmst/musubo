import { DEFAULT_MUSUBO_PRICE_SCHEDULE, jstDateOffset } from '@line-crm/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { WorkerBindings } from '../worker-bindings.js';

const mail = vi.hoisted(() => ({ send: vi.fn(async (_env: unknown, _message: { to: string; subject: string; body: string }) => {}) }));
vi.mock('./plain-mail.js', () => ({ sendPlainMail: mail.send }));

import { getNotificationCenter } from '@line-crm/db';
import { ringBillingFailure, settleBillingBell, unpaidNotice } from './musubo-billing-bell.js';
import { deliverCurrentBillingFailureNotice, sweepBillingFailureNotices } from './billing-invoice-notifications.js';
import { deliverMusuboPaidNotice } from './musubo-paid-notification.js';
import { notifyDispute, readDispute, reportLostContract } from './musubo-ops-notice.js';
import { getMusuboTenantBilling } from '@line-crm/db';
import { musuboBillingOverview } from './musubo-billing-overview.js';
import { sweepMusuboPriceChangeNotices } from './musubo-price-change-notification.js';
import { sweepMusuboSuspendedHolds } from './musubo-suspended-hold.js';
import { stripeApi, type StripeSubscription } from './stripe-api.js';

const day = (offset: number) => jstDateOffset(offset);
const NOW = new Date();
let fixture: SqliteD1;
let env: WorkerBindings;

function contract(patch: { interval?: 'month' | 'year'; friends?: number; discount?: number; discountEndsOn?: string | null } = {}) {
  fixture.raw.prepare(`INSERT INTO musubo_tenant_billing
    (tenant_id,pricing_snapshot_json,billing_interval,status,first_line_activated_at,first_charge_date,
      core_subscription_id,options_subscription_id,next_monthly_charge_at,next_annual_renewal_at,created_at,updated_at)
    VALUES (?,?,?,'active','2026-01-01','2026-02-01','sub_core','sub_options',?,?,'2026-01-01','2026-01-01')`)
    .run(DEFAULT_TENANT_ID, JSON.stringify({ lineBasicDiscountPercent: patch.discount ?? 0, discountEndsOn: patch.discountEndsOn ?? null,
      schedule: DEFAULT_MUSUBO_PRICE_SCHEDULE }), patch.interval ?? 'month', day(3), patch.interval === 'year' ? day(200) : null);
  fixture.raw.prepare(`INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret,tenant_id)
    VALUES ('line-1','line-1','LINE','token','secret',?)`).run(DEFAULT_TENANT_ID);
  fixture.raw.prepare(`INSERT INTO musubo_line_usage (line_account_id,tenant_id,status,activated_at,friend_count_excluding_blocked,friend_count_measured_on,updated_at)
    VALUES ('line-1',?,'active','2026-01-01',?,?,'2026-01-01')`).run(DEFAULT_TENANT_ID, patch.friends ?? 100, day(-1));
}
const invoice = (id: string, subscription: string, amount: number, status = 'paid', created = day(-28)) => fixture.raw
  .prepare(`INSERT INTO billing_invoices (id,tenant_id,stripe_customer_id,subscription_id,status,amount_due,amount_paid,paid_at,synced_at,created_at,period_start,period_end)
    VALUES (?,?,'cus_1',?,?,?,?,?,?,?,?,?)`).run(id, DEFAULT_TENANT_ID, subscription, status, amount, status === 'paid' ? amount : 0,
    status === 'paid' ? `${created}T00:00:00Z` : null, created, created, `${created}T00:00:00Z`, new Date(Date.parse(created) + 30 * 86_400_000).toISOString());
const failed = (invoiceId: string, daysAgo: number) => fixture.raw
  .prepare("INSERT INTO billing_events (id,type,tenant_id,summary,received_at) VALUES (?,'invoice.payment_failed',?,?,?)")
  .run(`evt_${invoiceId}`, DEFAULT_TENANT_ID, JSON.stringify({ state: 'completed', subjectId: invoiceId,
    created: Math.floor(NOW.getTime() / 1000) - daysAgo * 86_400 }), new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString());

beforeEach(() => {
  fixture = createTestD1();
  mail.send.mockClear();
  fixture.raw.prepare("UPDATE tenants SET plan_key='musubo',stripe_customer_id='cus_1',contact_email='owner@example.test',name='見本の会社' WHERE id=?").run(DEFAULT_TENANT_ID);
  env = { DB: fixture.db, STRIPE_SECRET_KEY: 'sk_test_x', ADMIN_PUBLIC_URL: 'https://admin.example.test', SUPPORT_NOTIFY_EMAIL: 'ops@example.test' } as WorkerBindings;
});
afterEach(() => { vi.restoreAllMocks(); fixture.raw.close(); });

describe('止まっている間の請求', () => {
  const paused: Record<string, boolean> = {};
  const subscription = (id: string): StripeSubscription => ({ id, status: 'past_due', customer: 'cus_1',
    metadata: { tenant_id: DEFAULT_TENANT_ID }, pause_collection: paused[id] ? { behavior: 'void' } : null, items: { data: [] } });
  beforeEach(() => {
    paused.sub_core = false; paused.sub_options = false;
    vi.spyOn(stripeApi, 'retrieveSubscription').mockImplementation(async (_env, id) => subscription(id));
    vi.spyOn(stripeApi, 'setMusuboCollectionPaused').mockImplementation(async (_env, id, value) => { paused[id] = value; return subscription(id); });
  });

  it('期限までは止めず、過ぎたら2つの契約とも新しい請求を止める', async () => {
    contract(); invoice('in_1', 'sub_core', 5900, 'open');
    fixture.raw.exec("UPDATE musubo_tenant_billing SET status='past_due'");
    failed('in_1', 6.5);
    expect(await sweepMusuboSuspendedHolds(env, NOW)).toEqual({ held: 0, released: 0, failed: 0 });
    expect(paused).toEqual({ sub_core: false, sub_options: false });
    const later = new Date(NOW.getTime() + 86_400_000);
    expect(await sweepMusuboSuspendedHolds(env, later)).toEqual({ held: 1, released: 0, failed: 0 });
    expect(paused).toEqual({ sub_core: true, sub_options: true });
    expect(await sweepMusuboSuspendedHolds(env, later)).toEqual({ held: 0, released: 0, failed: 0 });
  });

  it('支払って戻ったら請求を始め、途中で失敗しても次の回で続ける', async () => {
    contract(); invoice('in_1', 'sub_core', 5900, 'open'); failed('in_1', 8);
    fixture.raw.exec("UPDATE musubo_tenant_billing SET status='past_due'");
    await sweepMusuboSuspendedHolds(env, NOW);
    fixture.raw.exec("UPDATE musubo_tenant_billing SET status='active'");
    vi.mocked(stripeApi.setMusuboCollectionPaused).mockRejectedValueOnce(new Error('timeout'));
    expect(await sweepMusuboSuspendedHolds(env, NOW)).toEqual({ held: 0, released: 0, failed: 1 });
    expect(await sweepMusuboSuspendedHolds(env, NOW)).toEqual({ held: 0, released: 1, failed: 0 });
    expect(paused).toEqual({ sub_core: false, sub_options: false });
    expect(await sweepMusuboSuspendedHolds(env, NOW)).toEqual({ held: 0, released: 0, failed: 0 });
  });

  it('片方だけ止めた所で切れて、その間に支払われても、必ず戻す', async () => {
    contract(); invoice('in_1', 'sub_core', 5900, 'open'); failed('in_1', 8);
    fixture.raw.exec("UPDATE musubo_tenant_billing SET status='past_due'");
    vi.mocked(stripeApi.setMusuboCollectionPaused).mockImplementationOnce(async (_env, id, value) => { paused[id] = value; return subscription(id); })
      .mockRejectedValueOnce(new Error('timeout'));
    expect(await sweepMusuboSuspendedHolds(env, NOW)).toMatchObject({ held: 0, failed: 1 });
    expect(paused).toEqual({ sub_core: true, sub_options: false });
    fixture.raw.exec("UPDATE musubo_tenant_billing SET status='active'");
    expect(await sweepMusuboSuspendedHolds(env, NOW)).toEqual({ held: 0, released: 1, failed: 0 });
    expect(paused).toEqual({ sub_core: false, sub_options: false });
  });

  it('LINEの契約が消えたら、追加の料金の請求も止めて、運営に知らせる', async () => {
    contract();
    fixture.raw.exec("UPDATE musubo_tenant_billing SET status='past_due'");
    fixture.raw.prepare("INSERT INTO billing_events (id,type,tenant_id,summary) VALUES ('evt_del','customer.subscription.deleted',?,?)")
      .run(DEFAULT_TENANT_ID, JSON.stringify({ state: 'completed', subscriptionId: 'sub_core', created: 1 }));
    vi.mocked(stripeApi.retrieveSubscription).mockImplementation(async (_env, id) => ({ ...subscription(id), ...(id === 'sub_core' ? { status: 'canceled' } : {}) }));
    expect(await sweepMusuboSuspendedHolds(env, NOW)).toEqual({ held: 1, released: 0, failed: 0 });
    expect(paused).toEqual({ sub_core: false, sub_options: true });
    expect(mail.send).toHaveBeenCalledTimes(1);
  });

  describe('止まっている間に請求日が過ぎた時', () => {
    const restarted: string[] = [];
    const period = (id: string, end: string) => fixture.raw.prepare('UPDATE billing_invoices SET period_end=? WHERE id=?').run(`${end}T00:00:00+09:00`, id);
    const priced = (id: string): StripeSubscription => ({ ...subscription(id), status: 'active', current_period_start: 1, current_period_end: Math.floor(NOW.getTime() / 1000) + 20 * 86_400,
      metadata: { tenant_id: DEFAULT_TENANT_ID, purpose: id === 'sub_core' ? 'musubo_core' : 'musubo_options' },
      items: { data: [{ id: `si_${id}`, price: { id: `price_${id}`, product: id === 'sub_core' ? 'prod_core' : 'prod_options',
        unit_amount: id === 'sub_core' ? 5_900 : 0, currency: 'jpy', recurring: { interval: 'month' } } }] } });
    beforeEach(() => {
      restarted.length = 0;
      Object.assign(env, { STRIPE_PRODUCT_MUSUBO_CORE: 'prod_core', STRIPE_PRODUCT_MUSUBO_OPTIONS: 'prod_options' });
      vi.mocked(stripeApi.retrieveSubscription).mockImplementation(async (_env, id) => priced(id));
      vi.spyOn(stripeApi, 'restartMusuboCollection').mockImplementation(async (_env, id) => { restarted.push(id); paused[id] = false; return priced(id); });
      contract();
      invoice('in_core', 'sub_core', 5900, 'open', day(-40)); invoice('in_options', 'sub_options', 0, 'paid', day(-40)); failed('in_core', 40);
      period('in_core', day(-10)); period('in_options', day(-10));
      fixture.raw.exec("UPDATE musubo_tenant_billing SET status='past_due'");
    });
    const overview = async () => musuboBillingOverview(env.DB, DEFAULT_TENANT_ID, (await getMusuboTenantBilling(env.DB, DEFAULT_TENANT_ID))!);

    it('支払う前に今日からの分を見せ、戻った日に1回だけ新しい期間を始める', async () => {
      await sweepMusuboSuspendedHolds(env, NOW);
      expect((await overview()).restartCharge).toMatchObject({ date: day(0), amountYen: 5900 });
      fixture.raw.exec("UPDATE billing_invoices SET status='paid',amount_paid=amount_due WHERE id='in_core'; UPDATE musubo_tenant_billing SET status='active'");
      expect((await overview()).restartCharge?.amountYen).toBe(5900);
      vi.mocked(stripeApi.restartMusuboCollection).mockImplementationOnce(async (_env, id) => { restarted.push(id); paused[id] = false; return priced(id); })
        .mockRejectedValueOnce(new Error('timeout'));
      expect(await sweepMusuboSuspendedHolds(env, NOW)).toMatchObject({ released: 0, failed: 1 });
      expect(await sweepMusuboSuspendedHolds(env, NOW)).toMatchObject({ released: 1, failed: 0 });
      expect(restarted).toEqual(['sub_core', 'sub_options']);
      expect((await getMusuboTenantBilling(env.DB, DEFAULT_TENANT_ID))?.next_monthly_charge_at).toBe(day(20));
      expect(await sweepMusuboSuspendedHolds(env, NOW)).toEqual({ held: 0, released: 0, failed: 0 });
    });

    it('始め直せないまま1時間が過ぎたら、運営に1回だけ知らせ、戻せたら終わりにする', async () => {
      await sweepMusuboSuspendedHolds(env, NOW);
      fixture.raw.exec("UPDATE billing_invoices SET status='paid',amount_paid=amount_due; UPDATE musubo_tenant_billing SET status='active'");
      vi.mocked(stripeApi.restartMusuboCollection).mockRejectedValue(new Error('timeout'));
      const after = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
      await sweepMusuboSuspendedHolds(env, NOW); await sweepMusuboSuspendedHolds(env, after(55));
      expect(mail.send).not.toHaveBeenCalled();
      await sweepMusuboSuspendedHolds(env, after(60)); await sweepMusuboSuspendedHolds(env, after(65));
      expect(mail.send).toHaveBeenCalledTimes(1);
      expect(mail.send.mock.calls[0]![1].subject).toContain('請求を始め直せていません');
      vi.mocked(stripeApi.restartMusuboCollection).mockImplementation(async (_env, id) => { paused[id] = false; return priced(id); });
      expect(await sweepMusuboSuspendedHolds(env, after(70))).toMatchObject({ released: 1 });
      expect(fixture.raw.prepare("SELECT COUNT(*) AS n FROM billing_events WHERE type='musubo.hold_stuck'").get()).toEqual({ n: 0 });
    });

    it('年払いで追加の料金だけ請求日が過ぎた時は、追加の料金だけを始め直す', async () => {
      fixture.raw.prepare("UPDATE musubo_tenant_billing SET billing_interval='year',next_annual_renewal_at=?").run(day(200));
      vi.mocked(stripeApi.retrieveSubscription).mockImplementation(async (_env, id) => {
        const value = priced(id);
        return id === 'sub_core' ? { ...value, items: { data: [{ ...value.items.data[0]!, price: { ...value.items.data[0]!.price, unit_amount: 59_000, recurring: { interval: 'year' } } }] } } : value;
      });
      period('in_core', day(200));
      await sweepMusuboSuspendedHolds(env, NOW);
      fixture.raw.exec("UPDATE billing_invoices SET status='paid',amount_paid=amount_due; UPDATE musubo_tenant_billing SET status='active'");
      vi.spyOn(stripeApi, 'updateMusuboRecurringAmount').mockImplementation(async (_env, change) => ({ ...priced(change.subscriptionId),
        items: { data: [{ ...priced(change.subscriptionId).items.data[0]!, price: { ...priced(change.subscriptionId).items.data[0]!.price, unit_amount: change.amountYen, recurring: { interval: change.interval } } }] } }));
      expect(await sweepMusuboSuspendedHolds(env, NOW)).toMatchObject({ released: 1, failed: 0 });
      expect(restarted).toEqual(['sub_options']);
      expect(paused).toEqual({ sub_core: false, sub_options: false });
      expect((await getMusuboTenantBilling(env.DB, DEFAULT_TENANT_ID))?.next_annual_renewal_at).toBe(day(200));
    });

    it('解約の予約がある会社は、新しい期間を始めない', async () => {
      await sweepMusuboSuspendedHolds(env, NOW);
      fixture.raw.exec("UPDATE billing_invoices SET status='paid',amount_paid=amount_due; UPDATE musubo_tenant_billing SET status='active',termination_requested_at='2026-12-01'");
      expect(await sweepMusuboSuspendedHolds(env, NOW)).toMatchObject({ released: 1 });
      expect(restarted).toEqual([]);
    });

    it('請求日が過ぎていなければ、次の請求日のまま戻す', async () => {
      period('in_core', day(5)); period('in_options', day(5));
      await sweepMusuboSuspendedHolds(env, NOW);
      expect((await overview()).restartCharge).toBeNull();
      fixture.raw.exec("UPDATE billing_invoices SET status='paid'; UPDATE musubo_tenant_billing SET status='active'");
      expect(await sweepMusuboSuspendedHolds(env, NOW)).toMatchObject({ released: 1 });
      expect(restarted).toEqual([]);
    });

    it('停止中に無効になった請求は数えず、運営が無効にした未払いの期間は請求済みとして数える', async () => {
      await sweepMusuboSuspendedHolds(env, NOW);
      invoice('in_paused', 'sub_core', 5900, 'void', day(-10)); period('in_paused', day(20));
      expect((await overview()).restartCharge?.amountYen).toBe(5900);
      failed('in_paused', 9);
      expect((await overview()).restartCharge).toBeNull();
    });

    it('友だちの数を取り直せなくても、画面に出した額と同じ数で始め直す', async () => {
      await sweepMusuboSuspendedHolds(env, NOW);
      fixture.raw.exec("UPDATE musubo_line_usage SET friend_count_measured_on='2026-01-01',friend_count_excluding_blocked=3500");
      const update = vi.spyOn(stripeApi, 'updateMusuboRecurringAmount').mockImplementation(async (_env, change) => ({
        ...priced(change.subscriptionId), items: { data: [{ ...priced(change.subscriptionId).items.data[0]!,
          price: { ...priced(change.subscriptionId).items.data[0]!.price, unit_amount: change.amountYen } }] } }));
      expect((await overview()).restartCharge?.amountYen).toBe(7000);
      fixture.raw.exec("UPDATE billing_invoices SET status='paid',amount_paid=amount_due; UPDATE musubo_tenant_billing SET status='active'");
      expect(await sweepMusuboSuspendedHolds(env, NOW)).toMatchObject({ released: 1, failed: 0 });
      expect(update.mock.calls.map((call) => call[1].amountYen)).toEqual([1100]);
      expect(restarted).toEqual(['sub_core', 'sub_options']);
    });

    it('始め直しの請求が失敗し、もう片方の処理も切れた時は、続きを終えてから、期限を過ぎればまた止める', async () => {
      await sweepMusuboSuspendedHolds(env, NOW);
      fixture.raw.exec("UPDATE billing_invoices SET status='paid',amount_paid=amount_due; UPDATE musubo_tenant_billing SET status='active'");
      vi.mocked(stripeApi.restartMusuboCollection).mockImplementationOnce(async (_env, id) => { restarted.push(id); paused[id] = false; return priced(id); })
        .mockRejectedValueOnce(new Error('timeout'));
      expect(await sweepMusuboSuspendedHolds(env, NOW)).toMatchObject({ failed: 1 });
      invoice('in_new', 'sub_core', 5900, 'open', day(0)); period('in_new', day(31)); failed('in_new', 0);
      fixture.raw.exec("UPDATE musubo_tenant_billing SET status='past_due'");
      expect(await sweepMusuboSuspendedHolds(env, NOW)).toMatchObject({ released: 1, failed: 0 });
      expect(restarted).toEqual(['sub_core', 'sub_options']);
      expect(await sweepMusuboSuspendedHolds(env, new Date(NOW.getTime() + 8 * 86_400_000))).toMatchObject({ held: 1 });
      expect(paused).toEqual({ sub_core: true, sub_options: true });
    });

    it('支払いが済んで始め直しを待つ間は、今日の分を次の請求として出し、始まった後は1か月後を出す', async () => {
      await sweepMusuboSuspendedHolds(env, NOW);
      fixture.raw.exec("UPDATE billing_invoices SET status='paid',amount_paid=amount_due; UPDATE musubo_tenant_billing SET status='active'");
      expect((await overview()).nextCharge).toMatchObject({ date: day(0), amountYen: 5900 });
      invoice('in_new', 'sub_core', 5900, 'paid', day(0)); period('in_new', day(31));
      invoice('in_new_options', 'sub_options', 0, 'paid', day(0)); period('in_new_options', day(31));
      expect(await overview()).toMatchObject({ restartCharge: null, nextCharge: { date: day(31) } });
    });
  });

  it('ほかの会社の契約なら止めない', async () => {
    contract(); invoice('in_1', 'sub_core', 5900, 'open'); failed('in_1', 8);
    fixture.raw.exec("UPDATE musubo_tenant_billing SET status='past_due'");
    vi.mocked(stripeApi.retrieveSubscription).mockResolvedValue({ ...subscription('sub_core'), metadata: { tenant_id: 'other' } });
    expect(await sweepMusuboSuspendedHolds(env, NOW)).toEqual({ held: 0, released: 0, failed: 1 });
    expect(stripeApi.setMusuboCollectionPaused).not.toHaveBeenCalled();
  });
});

describe('次の請求額が変わる知らせ', () => {
  it('友だちの数で増える時に、前の額と次の額を1回だけ送る', async () => {
    contract({ friends: 3_500 }); invoice('in_core', 'sub_core', 5900); invoice('in_options', 'sub_options', 0);
    expect(await sweepMusuboPriceChangeNotices(env, NOW)).toEqual({ sent: 1, failed: 0 });
    const message = mail.send.mock.calls[0]![1];
    expect(message).toMatchObject({ to: 'owner@example.test', subject: '【musubo】次の請求額が変わります' });
    expect(message.body).toContain('¥5,900'); expect(message.body).toContain('¥7,000');
    expect(message.body).toContain('友だちの数が3,000人を超えたため');
    expect(await sweepMusuboPriceChangeNotices(env, NOW)).toEqual({ sent: 0, failed: 0 });
  });

  it('割引が終わる時は、理由を割引にする', async () => {
    contract({ discount: 50, discountEndsOn: day(-1) }); invoice('in_core', 'sub_core', 2950); invoice('in_options', 'sub_options', 0);
    expect(await sweepMusuboPriceChangeNotices(env, NOW)).toEqual({ sent: 1, failed: 0 });
    expect(mail.send.mock.calls[0]![1].body).toContain('割引の期間が終わるため');
  });

  it('同じ額・初めての請求・自分でLINEを減らした時は送らない', async () => {
    contract({ friends: 3_500 });
    expect(await sweepMusuboPriceChangeNotices(env, NOW)).toEqual({ sent: 0, failed: 0 });
    invoice('in_core', 'sub_core', 5900); invoice('in_options', 'sub_options', 1100);
    expect(await sweepMusuboPriceChangeNotices(env, NOW)).toEqual({ sent: 0, failed: 0 });
    fixture.raw.exec("UPDATE billing_invoices SET amount_due=6600 WHERE id='in_options'");
    fixture.raw.prepare(`INSERT INTO musubo_line_removals (id,tenant_id,line_account_id,status,effective_at,ended_at,requested_at,updated_at)
      VALUES ('r1',?,'line-1','ended',?,?,?,?)`).run(DEFAULT_TENANT_ID, day(-2), day(-2), day(-2), day(-2));
    expect(await sweepMusuboPriceChangeNotices(env, NOW)).toEqual({ sent: 0, failed: 0 });
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('再開した時の0円や、前の月より古い請求とは比べない', async () => {
    contract({ friends: 3_500 }); invoice('in_core', 'sub_core', 0); invoice('in_options', 'sub_options', 0);
    expect(await sweepMusuboPriceChangeNotices(env, NOW)).toEqual({ sent: 0, failed: 0 });
    fixture.raw.exec(`UPDATE billing_invoices SET amount_due=5900,created_at='${day(-60)}'`);
    expect(await sweepMusuboPriceChangeNotices(env, NOW)).toEqual({ sent: 0, failed: 0 });
  });

  it('前の請求日にLINEが減った分は、次の月の知らせを止めない', async () => {
    contract({ friends: 3_500 }); invoice('in_core', 'sub_core', 5900); invoice('in_options', 'sub_options', 0);
    fixture.raw.prepare(`INSERT INTO musubo_line_removals (id,tenant_id,line_account_id,status,effective_at,ended_at,requested_at,updated_at)
      VALUES ('r1',?,'line-1','ended',?,?,?,?)`).run(DEFAULT_TENANT_ID, `${day(-29)}T15:00:00.000Z`, `${day(-28)}T05:00:00.000Z`, day(-40), day(-28));
    expect(await sweepMusuboPriceChangeNotices(env, NOW)).toEqual({ sent: 1, failed: 0 });
  });

  it('年払いは、毎月の追加の料金どうしを比べる', async () => {
    contract({ interval: 'year', friends: 3_500 }); invoice('in_core', 'sub_core', 63_720, 'paid', day(-160));
    invoice('in_options', 'sub_options', 2200);
    expect(await sweepMusuboPriceChangeNotices(env, NOW)).toEqual({ sent: 1, failed: 0 });
    expect(mail.send.mock.calls[0]![1].body).toContain('¥2,200'); expect(mail.send.mock.calls[0]![1].body).toContain('¥1,100');
  });
});

describe('運営への知らせ', () => {
  const object = { id: 'dp_1', amount: 5900, currency: 'jpy', status: 'needs_response', payment_intent: 'pi_1',
    evidence_details: { due_by: Date.parse('2027-01-20T00:00:00Z') / 1000 } };

  it('利用料への異議だけを、期限と一緒に知らせる。利用は変えない', async () => {
    contract(); invoice('in_1', 'sub_core', 5900);
    vi.spyOn(stripeApi, 'retrievePaymentIntent').mockResolvedValue({ id: 'pi_1', invoice: 'in_1' });
    expect(await notifyDispute(env, readDispute(object)!, false)).toBe(DEFAULT_TENANT_ID);
    expect(await notifyDispute(env, readDispute(object)!, false)).toBe(DEFAULT_TENANT_ID);
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(mail.send.mock.calls[0]![1]).toMatchObject({ to: 'ops@example.test' });
    expect(mail.send.mock.calls[0]![1].body).toContain('見本の会社');
    expect(mail.send.mock.calls[0]![1].body).toContain('2027年1月20日');
    await notifyDispute(env, readDispute({ ...object, status: 'lost' })!, true);
    expect(mail.send.mock.calls[1]![1].body).toContain('未払いとして');
    expect(fixture.raw.prepare('SELECT status FROM musubo_tenant_billing').get()).toEqual({ status: 'active' });
    vi.mocked(stripeApi.retrievePaymentIntent).mockResolvedValue({ id: 'pi_1', invoice: null });
    expect(await notifyDispute(env, readDispute({ ...object, id: 'dp_2' })!, false)).toBeNull();
    expect(mail.send).toHaveBeenCalledTimes(2);
  });

  it('解約していないのに契約が消えた時だけ知らせる', async () => {
    contract();
    await reportLostContract(env, DEFAULT_TENANT_ID, 'sub_old');
    expect(mail.send).not.toHaveBeenCalled();
    await reportLostContract(env, DEFAULT_TENANT_ID, 'sub_core');
    expect(mail.send.mock.calls[0]![1].subject).toBe('【musubo 運営】請求の契約が消えています');
    fixture.raw.exec("UPDATE musubo_tenant_billing SET termination_requested_at='2027-01-01'");
    await reportLostContract(env, DEFAULT_TENANT_ID, 'sub_options');
    expect(mail.send).toHaveBeenCalledTimes(1);
  });
});

describe('支払えなかった時のベル', () => {
  const list = (staffId: string) => getNotificationCenter(fixture.db, { lineAccountId: 'line-1', staffId });
  beforeEach(() => {
    contract(); invoice('in_1', 'sub_core', 5900, 'open'); failed('in_1', 1);
    fixture.raw.exec("UPDATE musubo_tenant_billing SET status='past_due'");
    for (const role of ['owner', 'admin', 'staff']) fixture.raw.prepare(`INSERT INTO staff_members (id,name,role,api_key,tenant_id,is_active,invite_status)
      VALUES (?,?,?,?,?,1,'active')`).run(`s-${role}`, role, role, `key-${role}`, DEFAULT_TENANT_ID);
  });

  it('時期ごとに1回だけ出し、オーナーと管理者にだけ見せる', async () => {
    await deliverCurrentBillingFailureNotice(env, DEFAULT_TENANT_ID, NOW);
    await deliverCurrentBillingFailureNotice(env, DEFAULT_TENANT_ID, NOW);
    expect((await list('s-owner')).map((row) => row.title)).toEqual(['¥5,900のお支払いができませんでした']);
    expect(await list('s-admin')).toHaveLength(1);
    expect(await list('s-staff')).toHaveLength(0);
    await deliverCurrentBillingFailureNotice(env, DEFAULT_TENANT_ID, new Date(NOW.getTime() + 7 * 86_400_000));
    expect((await list('s-owner')).map((row) => row.title)).toContain('配信などを止めています');
  });

  it('2つの請求が失敗しても、合計の額で1回だけ知らせる', async () => {
    invoice('in_2', 'sub_options', 1100, 'open'); failed('in_2', 0.5);
    await deliverCurrentBillingFailureNotice(env, DEFAULT_TENANT_ID, NOW);
    // 後から届いた通知の方が、起きた時刻は早い。
    fixture.raw.prepare("UPDATE billing_events SET summary=? WHERE id='evt_in_2'").run(JSON.stringify({ state: 'completed',
      subjectId: 'in_2', created: Math.floor(NOW.getTime() / 1000) - 1.5 * 86_400 }));
    await deliverCurrentBillingFailureNotice(env, DEFAULT_TENANT_ID, NOW);
    expect((await list('s-owner')).map((row) => row.title)).toEqual(['¥7,000のお支払いができませんでした']);
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(mail.send.mock.calls[0]![1].body).toContain('¥7,000');
  });

  it('続けて届く失敗を少し待ち、同時に届いても、知らせは1つにする', async () => {
    fixture.raw.prepare("UPDATE billing_events SET summary=? WHERE id='evt_in_1'").run(JSON.stringify({ state: 'completed',
      subjectId: 'in_1', created: Math.floor(NOW.getTime() / 1000) - 60 }));
    expect(await deliverCurrentBillingFailureNotice(env, DEFAULT_TENANT_ID, NOW)).toBe(false);
    const failure = { invoiceId: 'in_1', amountYen: 5900, invoiceCreatedAt: '', failedAt: NOW.toISOString(), graceDeadlineAt: NOW.toISOString(), state: 'grace' as const, paymentUrl: null };
    const [one, two] = await Promise.all([unpaidNotice(env.DB, DEFAULT_TENANT_ID, failure, 'failed'),
      unpaidNotice(env.DB, DEFAULT_TENANT_ID, { ...failure, invoiceId: 'in_2', amountYen: 7000 }, 'failed')]);
    expect(two).toEqual(one);
  });

  it('知らせを書く直前に支払いが済んでいたら、エラーのまま残さない', async () => {
    await deliverCurrentBillingFailureNotice(env, DEFAULT_TENANT_ID, NOW);
    fixture.raw.exec("UPDATE billing_invoices SET status='paid',amount_paid=5900 WHERE id='in_1'");
    await settleBillingBell(env.DB, DEFAULT_TENANT_ID);
    await ringBillingFailure(env.DB, DEFAULT_TENANT_ID, { episode: 'in_1', amountYen: 5900, failedAt: NOW.toISOString(), graceDeadlineAt: NOW.toISOString() }, 'day_six');
    expect((await list('s-owner')).filter((row) => row.category === 'error')).toHaveLength(0);
  });

  it('請求が取り消された時は、支払い済みとは書かない', async () => {
    await deliverCurrentBillingFailureNotice(env, DEFAULT_TENANT_ID, NOW);
    fixture.raw.exec("UPDATE billing_invoices SET status='void' WHERE id='in_1'; UPDATE musubo_tenant_billing SET status='active'");
    await sweepBillingFailureNotices(env, NOW);
    expect((await list('s-owner')).map((row) => row.title)).toEqual(['お支払いは要らなくなりました']);
  });

  it('支払えたら「支払い済み」に変える', async () => {
    await deliverCurrentBillingFailureNotice(env, DEFAULT_TENANT_ID, NOW);
    await deliverCurrentBillingFailureNotice(env, DEFAULT_TENANT_ID, new Date(NOW.getTime() + 7 * 86_400_000));
    fixture.raw.prepare("UPDATE billing_invoices SET status='paid',amount_paid=5900,paid_at=? WHERE id='in_1'").run(NOW.toISOString());
    fixture.raw.exec("UPDATE musubo_tenant_billing SET status='active'");
    vi.spyOn(stripeApi, 'retrieveDefaultCard').mockResolvedValue(null);
    await deliverMusuboPaidNotice(env, 'in_1');
    expect((await list('s-owner')).map((row) => [row.title, row.category])).toEqual([['¥5,900：支払い済み', 'update']]);
  });
});
