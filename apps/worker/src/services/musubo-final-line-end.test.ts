import { tenantDueForPurgeCondition, tenantDueForPurgeParams, requestTenantDataPurge } from '@line-crm/db';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_MUSUBO_PRICE_SCHEDULE } from '@line-crm/shared';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import type { WorkerBindings } from '../worker-bindings.js';
import { stripeApi, type StripeSubscription } from './stripe-api.js';
import { getMusuboFinalLineEnd, requestMusuboFinalLineEnd,
  sweepMusuboFinalLineEnds, reconcileMusuboFinalLineEnd } from './musubo-final-line-end.js';

afterEach(() => vi.restoreAllMocks());

function fixture(interval: 'month' | 'year' = 'month', extra: string[] = []) {
  const sqlite = createTestD1();
  const tenantId = DEFAULT_TENANT_ID;
  sqlite.raw.prepare('UPDATE tenants SET stripe_customer_id=? WHERE id=?').run('cus_test', tenantId);
  const condition = { sourceConditionId: 'normal', sourceVersion: 1, internalName: '通常条件',
    appliedAt: '2026-11-09', trialPeriod: { unit: 'days', value: 30 },
    lineBasicDiscountPercent: 0, schedule: DEFAULT_MUSUBO_PRICE_SCHEDULE };
  sqlite.raw.prepare(`INSERT INTO musubo_tenant_billing
    (tenant_id,pricing_snapshot_json,billing_interval,status,first_line_activated_at,
      first_charge_date,core_subscription_id,options_subscription_id,
      next_monthly_charge_at,next_annual_renewal_at,created_at,updated_at)
    VALUES (?,?,?,'active','2026-11-09','2026-12-09','sub_core','sub_options',
      '2027-02-09','2027-12-09','2026-11-09','2026-11-09')`)
    .run(tenantId, JSON.stringify(condition), interval);
  sqlite.raw.prepare(`INSERT INTO line_accounts
    (id,channel_id,name,channel_access_token,channel_secret,tenant_id,is_active)
    VALUES ('line-one','line-one','店舗LINE','token','secret',?,1)`).run(tenantId);
  sqlite.raw.prepare(`INSERT INTO musubo_line_usage
    (line_account_id,tenant_id,status,updated_at) VALUES ('line-one',?,'active','2026-11-09')`)
    .run(tenantId);
  for (const id of extra) {
    sqlite.raw.prepare(`INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret,tenant_id,is_active)
      VALUES (?,?,?,'token','secret',?,1)`).run(id, id, id, tenantId);
    sqlite.raw.prepare(`INSERT INTO musubo_line_usage (line_account_id,tenant_id,status,updated_at)
      VALUES (?,?,'active','2026-11-09')`).run(id, tenantId);
  }
  const subscriptions = new Map<string, StripeSubscription>();
  for (const purpose of ['core', 'options'] as const) {
    const id = `sub_${purpose}`;
    subscriptions.set(id, { id, status: 'active', customer: 'cus_test',
      metadata: { tenant_id: tenantId, purpose: `musubo_${purpose}` },
      items: { data: [{ price: { id: `price_${purpose}` } }] } });
  }
  vi.spyOn(stripeApi, 'retrieveSubscription').mockImplementation(async (_env, id) => subscriptions.get(id)!);
  const schedule = vi.spyOn(stripeApi, 'scheduleMusuboTermination').mockImplementation(async (_env, id, epoch) => {
    const value = { ...subscriptions.get(id)!, cancel_at: epoch };
    subscriptions.set(id, value);
    return value;
  });
  const undo = vi.spyOn(stripeApi, 'undoMusuboTermination').mockImplementation(async (_env, id) => {
    const value = { ...subscriptions.get(id)!, cancel_at: null, cancel_at_period_end: false };
    subscriptions.set(id, value);
    return value;
  });
  const cancel = vi.spyOn(stripeApi, 'cancelMusuboSubscription').mockImplementation(async (_env, id) => {
    const value = { ...subscriptions.get(id)!, status: 'canceled' };
    subscriptions.set(id, value);
    return value;
  });
  return { sqlite, tenantId, env: { DB: sqlite.db } as WorkerBindings, schedule, undo, cancel };
}

it('schedules both contracts at the next monthly charge and allows undo before the end', async () => {
  const setup = fixture();
  const now = '2027-01-09T00:00:00.000Z';
  expect(await requestMusuboFinalLineEnd(setup.env, setup.tenantId, 'schedule', now)).toBe('scheduled');
  const view = await getMusuboFinalLineEnd(setup.env, setup.tenantId, now);
  expect(view.scheduledEndAt).toBe('2027-02-08T15:00:00.000Z');
  expect(setup.schedule).toHaveBeenCalledTimes(2);
  expect(setup.sqlite.raw.prepare('SELECT is_active FROM line_accounts WHERE id=?').get('line-one'))
    .toMatchObject({ is_active: 1 });
  expect(setup.sqlite.raw.prepare(`SELECT event,snapshot_json FROM musubo_final_line_notices
    WHERE tenant_id=? AND event='scheduled'`).get(setup.tenantId))
    .toMatchObject({ event: 'scheduled' });
  expect(await requestMusuboFinalLineEnd(setup.env, setup.tenantId, 'cancel', now)).toBe('choose');
  expect(setup.undo).toHaveBeenCalledTimes(2);
  expect(setup.sqlite.raw.prepare('SELECT termination_effective_at FROM musubo_tenant_billing WHERE tenant_id=?')
    .get(setup.tenantId)).toMatchObject({ termination_effective_at: null });
  expect(setup.sqlite.raw.prepare(`SELECT COUNT(*) AS count FROM musubo_final_line_notices
    WHERE tenant_id=? AND event='cancelled'`).get(setup.tenantId)).toMatchObject({ count: 1 });
});

it('stops the final LINE immediately and cancels both contracts without a new invoice', async () => {
  const setup = fixture('year');
  const now = '2027-01-09T00:00:00.000Z';
  expect(await requestMusuboFinalLineEnd(setup.env, setup.tenantId, 'now', now)).toBe('ended');
  expect(setup.cancel).toHaveBeenCalledTimes(2);
  expect(setup.sqlite.raw.prepare('SELECT status FROM musubo_tenant_billing WHERE tenant_id=?')
    .get(setup.tenantId)).toMatchObject({ status: 'ended' });
  expect(setup.sqlite.raw.prepare('SELECT is_active FROM line_accounts WHERE id=?').get('line-one'))
    .toMatchObject({ is_active: 0 });
  expect(setup.sqlite.raw.prepare(`SELECT COUNT(*) AS count FROM musubo_final_line_notices
    WHERE tenant_id=? AND event='immediate'`).get(setup.tenantId)).toMatchObject({ count: 1 });
});

it('keeps the annual contract and monthly options until the annual renewal, then ends both', async () => {
  const setup = fixture('year');
  const now = '2027-01-09T00:00:00.000Z';
  expect(await requestMusuboFinalLineEnd(setup.env, setup.tenantId, 'schedule', now)).toBe('scheduled');
  const annualEnd = Math.floor(Date.parse('2027-12-08T15:00:00.000Z') / 1000);
  expect(setup.schedule.mock.calls.map((call) => call[2])).toEqual([annualEnd, annualEnd]);
  expect(await sweepMusuboFinalLineEnds(setup.env, '2027-02-09T00:00:00.000Z'))
    .toEqual({ processed: 0, failed: 0 });
  expect(setup.sqlite.raw.prepare('SELECT is_active FROM line_accounts WHERE id=?').get('line-one'))
    .toMatchObject({ is_active: 1 });
  expect(await sweepMusuboFinalLineEnds(setup.env, '2027-12-08T15:00:00.000Z'))
    .toEqual({ processed: 1, failed: 0 });
  expect(setup.cancel).toHaveBeenCalledTimes(2);
});

it('allows immediate termination while an earlier invoice remains unpaid', async () => {
  const setup = fixture();
  setup.sqlite.raw.prepare(`UPDATE musubo_tenant_billing SET status='past_due',next_monthly_charge_at=NULL
    WHERE tenant_id=?`).run(setup.tenantId);
  const now = '2027-01-09T00:00:00.000Z';
  expect((await getMusuboFinalLineEnd(setup.env, setup.tenantId, now)).defaultEndAt).toBeNull();
  expect(await requestMusuboFinalLineEnd(setup.env, setup.tenantId, 'now', now)).toBe('ended');
});

it('does not end the only active LINE while a paid addition is awaiting activation', async () => {
  const setup = fixture();
  setup.sqlite.raw.prepare(`INSERT INTO musubo_pending_additions
    (id,tenant_id,kind,status,amount_due_yen,price_snapshot_json,expires_at,created_at,updated_at)
    VALUES ('addition-1',?,'line','paid',0,'{}','2027-02-01','2027-01-01','2027-01-01')`)
    .run(setup.tenantId);
  await expect(requestMusuboFinalLineEnd(setup.env, setup.tenantId, 'now',
    '2027-01-09T00:00:00.000Z')).rejects.toThrow('PENDING_ADDITION');
  expect(setup.cancel).not.toHaveBeenCalled();
});

it('recovers a partial Stripe failure from the saved intent without reactivating a canceled contract', async () => {
  const setup = fixture();
  const now = '2027-01-09T00:00:00.000Z';
  setup.cancel.mockRejectedValueOnce(new Error('Stripe unavailable'));
  await expect(requestMusuboFinalLineEnd(setup.env, setup.tenantId, 'now', now)).rejects.toThrow();
  expect(setup.sqlite.raw.prepare(`SELECT COUNT(*) AS count FROM musubo_final_line_notices
    WHERE tenant_id=?`).get(setup.tenantId)).toMatchObject({ count: 0 });
  expect(setup.sqlite.raw.prepare('SELECT is_active FROM line_accounts WHERE id=?').get('line-one'))
    .toMatchObject({ is_active: 0 });
  expect(await sweepMusuboFinalLineEnds(setup.env, now)).toEqual({ processed: 1, failed: 0 });
  expect(setup.sqlite.raw.prepare('SELECT status FROM musubo_tenant_billing WHERE tenant_id=?')
    .get(setup.tenantId)).toMatchObject({ status: 'ended' });
  expect(setup.sqlite.raw.prepare(`SELECT COUNT(*) AS count FROM musubo_final_line_notices
    WHERE tenant_id=? AND event='immediate'`).get(setup.tenantId)).toMatchObject({ count: 1 });
});

it('ends a contract with three LINE accounts together', async () => {
  const setup = fixture('month', ['line-two', 'line-three']);
  const now = '2027-01-09T00:00:00.000Z';
  expect((await getMusuboFinalLineEnd(setup.env, setup.tenantId, now)).lineNames).toHaveLength(3);
  expect(await requestMusuboFinalLineEnd(setup.env, setup.tenantId, 'now', now)).toBe('ended');
  expect(setup.sqlite.raw.prepare('SELECT COUNT(*) AS count FROM line_accounts WHERE is_active=1 AND tenant_id=?')
    .get(setup.tenantId)).toMatchObject({ count: 0 });
  expect(setup.sqlite.raw.prepare(`SELECT COUNT(*) AS count FROM musubo_line_usage WHERE status='ended'`).get())
    .toMatchObject({ count: 3 });
  expect(JSON.parse((setup.sqlite.raw.prepare(`SELECT snapshot_json FROM musubo_final_line_notices`)
    .get() as { snapshot_json: string }).snapshot_json).lineName).toContain('ほか2個');
});

it('undoing a three-LINE termination keeps the separately scheduled removal and quotes every LINE', async () => {
  const setup = fixture('month', ['line-two', 'line-three']);
  setup.sqlite.raw.prepare(`INSERT INTO musubo_line_removals (id,tenant_id,line_account_id,status,effective_at,requested_at,updated_at)
    VALUES ('removal',?,'line-three','scheduled','2027-02-08T15:00:00.000Z','2027-01-02','2027-01-02')`).run(setup.tenantId);
  setup.sqlite.raw.exec(`UPDATE musubo_line_usage SET status='ending' WHERE line_account_id='line-three'`);
  const now = '2027-01-09T00:00:00.000Z';
  await requestMusuboFinalLineEnd(setup.env, setup.tenantId, 'schedule', now);
  expect(await requestMusuboFinalLineEnd(setup.env, setup.tenantId, 'cancel', now)).toBe('choose');
  expect(setup.sqlite.raw.prepare('SELECT line_account_id,status FROM musubo_line_usage ORDER BY line_account_id').all())
    .toEqual([{ line_account_id: 'line-one', status: 'active' }, { line_account_id: 'line-three', status: 'ending' },
      { line_account_id: 'line-two', status: 'active' }]);
  expect(JSON.parse((setup.sqlite.raw.prepare(`SELECT snapshot_json FROM musubo_final_line_notices WHERE event='cancelled'`)
    .get() as { snapshot_json: string }).snapshot_json).nextChargeYen).toBe(13800);
});

it('starts retention once when the contract ends', async () => {
  const setup = fixture();
  setup.sqlite.raw.prepare("UPDATE tenants SET plan_status='exempt' WHERE id=?").run(setup.tenantId);
  await requestMusuboFinalLineEnd(setup.env, setup.tenantId, 'now', '2027-01-09T15:00:00.000Z');
  const anchor = () => setup.sqlite.raw.prepare('SELECT retention_anchor_at FROM tenants WHERE id=?').get(setup.tenantId);
  expect(anchor()).toEqual({ retention_anchor_at: '2027-01-10T00:00:00.000+09:00' });
  await reconcileMusuboFinalLineEnd(setup.env, setup.tenantId, '2027-01-10T15:00:00.000Z');
  expect(anchor()).toEqual({ retention_anchor_at: '2027-01-10T00:00:00.000+09:00' });
});

it('replaces a stale retention start with the current contract end', async () => {
  const setup = fixture();
  setup.sqlite.raw.prepare("UPDATE tenants SET plan_status='exempt',retention_anchor_at=? WHERE id=?")
    .run('2026-01-09T00:00:00.000+09:00', setup.tenantId);
  const now = '2027-01-10T15:00:00.000Z';
  await requestMusuboFinalLineEnd(setup.env, setup.tenantId, 'now', now);
  expect(setup.sqlite.raw.prepare('SELECT retention_anchor_at FROM tenants WHERE id=?').get(setup.tenantId))
    .toEqual({ retention_anchor_at: '2027-01-11T00:00:00.000+09:00' });
  expect(setup.sqlite.raw.prepare(`SELECT id FROM tenants WHERE id=? AND ${tenantDueForPurgeCondition()}`)
    .all(setup.tenantId, ...tenantDueForPurgeParams(now))).toEqual([]);
});

it('keeps the winning end time when concurrent ending attempts finish out of order', async () => {
  const setup = fixture();
  await requestMusuboFinalLineEnd(setup.env, setup.tenantId, 'schedule', '2027-01-09T00:00:00.000Z');
  let entered!: () => void;
  const firstEntered = new Promise<void>(resolve => { entered = resolve; });
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const original = setup.env.DB;
  const DB = new Proxy(original, { get(target, prop) {
    if (prop === 'batch') return async (statements: D1PreparedStatement[]) => {
      calls += 1;
      if (calls === 1) { entered(); await released; }
      return target.batch(statements);
    };
    return Reflect.get(target, prop);
  }});
  const first = reconcileMusuboFinalLineEnd({ ...setup.env, DB }, setup.tenantId, '2027-02-09T00:00:00.000Z');
  const rejected = expect(first).rejects.toThrow('Termination state changed');
  await firstEntered;
  try {
    expect(await reconcileMusuboFinalLineEnd(setup.env, setup.tenantId, '2027-02-09T00:01:00.000Z')).toBe('ended');
  } finally { release(); }
  await rejected;
  const anchor = () => setup.sqlite.raw.prepare('SELECT retention_anchor_at FROM tenants WHERE id=?').get(setup.tenantId);
  expect(anchor()).toEqual({ retention_anchor_at: '2027-02-09T09:01:00.000+09:00' });
  await reconcileMusuboFinalLineEnd(setup.env, setup.tenantId, '2027-02-10T00:01:00.000Z');
  expect(anchor()).toEqual({ retention_anchor_at: '2027-02-09T09:01:00.000+09:00' });
});

it('retains an explicit early purge request across contract ending', async () => {
  const setup = fixture();
  setup.sqlite.raw.prepare("UPDATE tenants SET plan_status='exempt' WHERE id=?").run(setup.tenantId);
  await requestTenantDataPurge(setup.env.DB, setup.tenantId, '2027-01-09T00:00:00.000+09:00');
  const now = '2027-01-10T15:00:00.000Z';
  await requestMusuboFinalLineEnd(setup.env, setup.tenantId, 'now', now);
  expect(setup.sqlite.raw.prepare('SELECT purge_requested_at FROM tenants WHERE id=?').get(setup.tenantId))
    .toEqual({ purge_requested_at: '2027-01-09T00:00:00.000+09:00' });
  expect(setup.sqlite.raw.prepare(`SELECT id FROM tenants WHERE id=? AND ${tenantDueForPurgeCondition()}`)
    .all(setup.tenantId, ...tenantDueForPurgeParams(now))).toHaveLength(1);
});
