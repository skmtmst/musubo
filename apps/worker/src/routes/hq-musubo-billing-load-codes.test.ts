import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MUSUBO_PRICE_SCHEDULE } from '@line-crm/shared';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { StripeApiError, stripeApi } from '../services/stripe-api.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { hqMusuboLineAddition } from './hq-musubo-line-addition.js';
import { hqMusuboLineResumption } from './hq-musubo-line-resumption.js';
import { hqMusuboFinalLineEnd } from './hq-musubo-final-line-end.js';

const tenantId = DEFAULT_TENANT_ID;
const owner: AuthenticatedStaff = {
  id: 'owner-1', role: 'owner', name: 'オーナー', readOnly: false, tenantId,
};

function makeApp(db: D1Database) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('staff', { ...owner });
    await next();
  });
  app.route('/', hqMusuboLineAddition);
  app.route('/', hqMusuboLineResumption);
  app.route('/', hqMusuboFinalLineEnd);
  return (path: string) => app.request(path, { method: 'GET' }, {
    DB: db,
    STRIPE_SECRET_KEY: 'sk_test_dummy',
    STRIPE_PRODUCT_MUSUBO_CORE: 'prod_core',
    STRIPE_PRODUCT_MUSUBO_OPTIONS: 'prod_options',
  } as Env['Bindings']);
}

function seedActiveContract(raw: ReturnType<typeof createTestD1>['raw']) {
  const condition = {
    sourceConditionId: 'normal', sourceVersion: 1, internalName: '通常条件',
    appliedAt: '2026-11-09', trialPeriod: { unit: 'days', value: 30 },
    lineBasicDiscountPercent: 0, discountEndsOn: null, schedule: DEFAULT_MUSUBO_PRICE_SCHEDULE,
  };
  raw.prepare('UPDATE tenants SET stripe_customer_id=? WHERE id=?').run('cus_test_1', tenantId);
  raw.prepare(`INSERT INTO musubo_tenant_billing
    (tenant_id,pricing_snapshot_json,billing_interval,status,first_line_activated_at,first_charge_date,
      core_subscription_id,options_subscription_id,created_at,updated_at)
    VALUES (?,?,'month','active','2026-11-09','2026-12-09','sub_core','sub_options','2026-11-09','2026-11-09')`)
    .run(tenantId, JSON.stringify(condition));
  raw.prepare(`INSERT INTO line_accounts
    (id,channel_id,name,channel_access_token,channel_secret,tenant_id,is_active)
    VALUES ('line-1','ch-1','公式LINE','token','secret',?,1)`).run(tenantId);
  raw.prepare(`INSERT INTO musubo_line_usage
    (line_account_id,tenant_id,status,friend_count_excluding_blocked,friend_count_measured_on,updated_at)
    VALUES ('line-1',?,'active',100,'2026-11-08','2026-11-09')`).run(tenantId);
}

afterEach(() => vi.restoreAllMocks());

describe('統括料金 GET 409 のエラーコード分離', () => {
  it('LINE追加料金：契約なしは前提不足コード、Stripe一時失敗は一時不可コードを返す', async () => {
    const empty = createTestD1();
    const resEmpty = await makeApp(empty.db)('/api/hq/billing/musubo/line-addition');
    expect(resEmpty.status).toBe(409);
    expect(await resEmpty.json()).toMatchObject({
      success: false,
      code: 'MUSUBO_ADDITION_PRECONDITION_UNMET',
    });

    const active = createTestD1();
    seedActiveContract(active.raw);
    vi.spyOn(stripeApi, 'retrieveSubscription')
      .mockRejectedValueOnce(new StripeApiError(502, 'Stripe temporary error'));
    const resTemp = await makeApp(active.db)('/api/hq/billing/musubo/line-addition');
    expect(resTemp.status).toBe(409);
    expect(await resTemp.json()).toMatchObject({
      success: false,
      code: 'MUSUBO_ADDITION_TEMPORARY_UNAVAILABLE',
    });
  });

  it('利用再開料金：終了済み契約なしは前提不足コード、Stripe一時失敗は一時不可コードを返す', async () => {
    const empty = createTestD1();
    const resEmpty = await makeApp(empty.db)('/api/hq/billing/musubo/resumption');
    expect(resEmpty.status).toBe(409);
    expect(await resEmpty.json()).toMatchObject({
      success: false,
      code: 'MUSUBO_RESUMPTION_PRECONDITION_UNMET',
    });

    const pending = createTestD1();
    pending.raw.prepare('UPDATE tenants SET stripe_customer_id=? WHERE id=?').run('cus_test_1', tenantId);
    pending.raw.prepare(`INSERT INTO musubo_tenant_billing
      (tenant_id,pricing_snapshot_json,billing_interval,status,resumption_consented_at,
        resumption_requested_at,resumption_line_account_id,resumption_friend_count,
        resumption_friend_measured_on,resumption_offer_json,created_at,updated_at)
      VALUES (?,'{}','month','ended','2026-11-10T00:00:00Z','2026-11-10T00:01:00Z',
        'line-1',100,'2026-11-09','{}','2026-11-09','2026-11-10')`).run(tenantId);
    vi.spyOn(stripeApi, 'listCustomerSubscriptions')
      .mockRejectedValueOnce(new StripeApiError(503, 'Stripe temporary error'));
    const resTemp = await makeApp(pending.db)('/api/hq/billing/musubo/resumption');
    expect(resTemp.status).toBe(409);
    expect(await resTemp.json()).toMatchObject({
      success: false,
      code: 'MUSUBO_RESUMPTION_TEMPORARY_UNAVAILABLE',
    });
  });

  it('再開の決済結果：再開未着手は前提不足コード、再開反映待ち中は確認中コードを返す', async () => {
    const empty = createTestD1();
    const resEmpty = await makeApp(empty.db)('/api/hq/billing/musubo/resumption/complete');
    expect(resEmpty.status).toBe(409);
    expect(await resEmpty.json()).toMatchObject({
      success: false,
      code: 'MUSUBO_RESUMPTION_PRECONDITION_UNMET',
    });

    const inFlight = createTestD1();
    inFlight.raw.prepare(`INSERT INTO musubo_tenant_billing
      (tenant_id,pricing_snapshot_json,billing_interval,status,resumption_consented_at,
        resumption_requested_at,resumption_line_account_id,resumption_friend_count,
        resumption_friend_measured_on,resumption_offer_json,created_at,updated_at)
      VALUES (?,'{}','month','ended','2026-11-10T00:00:00Z','2026-11-10T00:01:00Z',
        'line-1',100,'2026-11-09','{}','2026-11-09','2026-11-10')`).run(tenantId);
    const resPending = await makeApp(inFlight.db)('/api/hq/billing/musubo/resumption/complete');
    expect(resPending.status).toBe(409);
    expect(await resPending.json()).toMatchObject({
      success: false,
      code: 'MUSUBO_RESUMPTION_PAYMENT_PENDING',
    });
  });

  it('再開の決済結果：DBの取り直しが一時失敗したときは前提不足にせず一時不可コードを返す', async () => {
    const empty = createTestD1();
    let calls = 0;
    const flakyDb = {
      prepare: (sql: string) => {
        calls += 1;
        if (calls >= 2) throw new Error('D1 temporary failure on retry read');
        return empty.db.prepare(sql);
      },
    } as unknown as D1Database;
    const resRetryFail = await makeApp(flakyDb)('/api/hq/billing/musubo/resumption/complete');
    expect(calls).toBe(2);
    expect(resRetryFail.status).toBe(409);
    expect(await resRetryFail.json()).toMatchObject({
      success: false,
      code: 'MUSUBO_RESUMPTION_TEMPORARY_UNAVAILABLE',
    });

    const brokenDb = {
      prepare: () => { throw new Error('D1 temporary failure'); },
    } as unknown as D1Database;
    const resFirstFail = await makeApp(brokenDb)('/api/hq/billing/musubo/resumption/complete');
    expect(resFirstFail.status).toBe(409);
    expect(await resFirstFail.json()).toMatchObject({
      success: false,
      code: 'MUSUBO_RESUMPTION_TEMPORARY_UNAVAILABLE',
    });
  });

  it('最後のLINE利用終了：契約なしは前提不足コード、DB一時失敗は一時不可コードを返す', async () => {
    const empty = createTestD1();
    const resEmpty = await makeApp(empty.db)('/api/hq/billing/musubo/last-line-end');
    expect(resEmpty.status).toBe(409);
    expect(await resEmpty.json()).toMatchObject({
      success: false,
      code: 'MUSUBO_FINAL_LINE_END_PRECONDITION_UNMET',
    });

    const brokenDb = {
      prepare: () => { throw new Error('D1 temporary failure'); },
    } as unknown as D1Database;
    const resTemp = await makeApp(brokenDb)('/api/hq/billing/musubo/last-line-end');
    expect(resTemp.status).toBe(409);
    expect(await resTemp.json()).toMatchObject({
      success: false,
      code: 'MUSUBO_FINAL_LINE_END_TEMPORARY_UNAVAILABLE',
    });
  });
});
