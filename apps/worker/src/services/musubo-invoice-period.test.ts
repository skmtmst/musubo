import { afterEach, expect, it, vi } from 'vitest';
import { getMusuboTenantBilling } from '@line-crm/db';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { missedMusuboContracts } from './musubo-restart-charge.js';

import { sweepMusuboSuspendedHolds } from './musubo-suspended-hold.js';
import { stripeApi } from './stripe-api.js';
import type { WorkerBindings } from '../worker-bindings.js';
vi.mock('./musubo-recurring-prices.js', () => ({ reconcileMusuboRecurringPrices: vi.fn(async () => true), nextChargeDate: () => '2027-12-31', refreshMusuboUsage: vi.fn() }));
afterEach(() => vi.restoreAllMocks());

for (const interval of ['month', 'year']) for (const shape of ['old', 'correct', 'mixed']) {
  for (const expired of [false, true]) it(`${interval} ${shape} expired=${expired} without Stripe`, async () => {
    const f = createTestD1();
    try {
      f.raw.prepare(`INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,core_subscription_id,options_subscription_id,created_at,updated_at)
        VALUES (?,'{}',?,'active','core','options','2026-01-01','2026-01-01')`).run(DEFAULT_TENANT_ID, interval);
      for (const id of ['core', 'options']) {
        const old = shape === 'old' || shape === 'mixed' && id === 'core';
        f.raw.prepare(`INSERT INTO billing_invoices(id,tenant_id,subscription_id,status,amount_due,amount_paid,period_start,period_end,created_at,synced_at)
          VALUES (?,?,?,'paid',100,100,?,?,?,?)`).run(id, DEFAULT_TENANT_ID, id,
          old ? '2026-10-01' : '2026-11-01', old ? '2026-11-01' : expired ? '2026-12-01' : '2027-12-01', '2026-11-01', '2026-11-01');
      }
      const billing = (await getMusuboTenantBilling(f.db, DEFAULT_TENANT_ID))!;
      const result = missedMusuboContracts(f.db, billing, new Date('2026-12-31'));
      if (shape !== 'correct') await expect(result).rejects.toThrow('service period');
      else expect(await result).toEqual(expired ? ['core', 'options'] : []);
      f.raw.prepare("INSERT INTO billing_events(id,type,tenant_id,summary) VALUES (?,'musubo.hold',?,'held')").run(`musubo-hold:${DEFAULT_TENANT_ID}`, DEFAULT_TENANT_ID);
      vi.spyOn(stripeApi, 'retrieveSubscription').mockImplementation(async (_env, id) => ({ id, status: 'active', metadata: { tenant_id: DEFAULT_TENANT_ID }, pause_collection: { behavior: 'void' } }) as never);
      const restart = vi.spyOn(stripeApi, 'restartMusuboCollection').mockResolvedValue({ pause_collection: null } as never);
      vi.spyOn(stripeApi, 'setMusuboCollectionPaused').mockResolvedValue({ pause_collection: null } as never);
      const outcome = await sweepMusuboSuspendedHolds({ DB: f.db, STRIPE_SECRET_KEY: 'mock' } as WorkerBindings, new Date('2026-12-31T00:10:00Z'));
      expect(outcome).toMatchObject(shape === 'correct' ? { released: 1, failed: 0 } : { released: 0, failed: 1 });
      expect(restart).toHaveBeenCalledTimes(shape === 'correct' && expired ? 2 : 0);
      if (shape !== 'correct') expect(f.raw.prepare("SELECT COUNT(*) AS n FROM billing_events WHERE type='musubo.hold_stuck'").get()).toEqual({ n: 1 });
    } finally { f.raw.close(); }
  });
}

import { requireMusuboServicePeriod } from './musubo-invoice-period.js';
it.each([
  { created_at: 'invalid', period_start: '2026-01-01', period_end: '2027-01-01' },
  { created_at: '2026-01-01', period_start: '2027-02-01', period_end: '2027-01-01' },
  { created_at: '2026-12-01', period_start: '2026-01-01', period_end: '2026-12-01' },
])('rejects unproven service dates %j', (row) => {
  expect(() => requireMusuboServicePeriod(row)).toThrow('service period');
});

import { sweepMusuboPaidNotices } from './musubo-paid-notification.js';
it('利用期間を読み直す前の入金には送らず、後の入金だけを拾う', async () => {
  const f = createTestD1();
  try {
    f.raw.prepare(`INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,core_subscription_id,created_at,updated_at)
      VALUES (?,'{}','month','active','core','2026-01-01','2026-01-01')`).run(DEFAULT_TENANT_ID);
    for (const [id, paid] of [['before', '2026-12-30T00:00:00Z'], ['after', '2026-12-30T12:00:00Z']]) {
      f.raw.prepare(`INSERT INTO billing_invoices(id,tenant_id,subscription_id,status,amount_due,amount_paid,period_start,period_end,paid_at,created_at,synced_at)
        VALUES (?,?,'core','paid',100,100,'2026-12-29','2027-01-29',?,'2026-12-29','2026-12-29')`).run(id, DEFAULT_TENANT_ID, paid);
    }
    const run = () => sweepMusuboPaidNotices({ DB: f.db } as WorkerBindings, new Date('2026-12-31T00:00:00Z'));
    expect(await run()).toEqual({ checked: 0, failed: 0 });
    f.raw.prepare("INSERT INTO platform_settings(key,value) VALUES('billing_invoices_periods_synced_at','2026-12-30T15:00:00.000+09:00')").run();
    expect((await run()).checked).toBe(1);
    f.raw.prepare("INSERT INTO platform_settings(key,value) VALUES('billing_invoices_periods_sync_started_at','2026-12-30T01:00:00Z')").run();
    f.raw.prepare("UPDATE platform_settings SET value='2026-12-30T23:00:00Z' WHERE key='billing_invoices_periods_synced_at'").run();
    expect((await run()).checked).toBe(1);
  } finally { f.raw.close(); }
});
