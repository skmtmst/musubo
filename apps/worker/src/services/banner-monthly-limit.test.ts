import { expect, it } from 'vitest';
import { getTenantBilling } from '@line-crm/db';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { resolveBannerMonthlyLimit } from './banner-monthly-limit.js';
import { resolveTenantEntitlements } from './billing-plans.js';

const tenantId = DEFAULT_TENANT_ID;
const now = new Date('2026-12-01T00:00:00Z');

function musuboFixture(status: 'trialing' | 'active') {
  const fixture = createTestD1();
  fixture.raw.prepare("UPDATE tenants SET plan_key='musubo' WHERE id=?").run(tenantId);
  fixture.raw.prepare(`INSERT INTO musubo_tenant_billing
    (tenant_id,pricing_snapshot_json,billing_interval,status,first_line_activated_at,
      first_charge_date,core_subscription_id,options_subscription_id,created_at,updated_at)
    VALUES (?,'{}','month',?,'2026-11-09','2026-12-09','sub_core','sub_options','2026-11-09','2026-11-09')`)
    .run(tenantId, status);
  const addLine = (id: string, usage: 'pending' | 'active' | 'ending' | 'ended') => {
    fixture.raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
      VALUES (?, ?, ?, '', '', 1, ?)`).run(id, `channel-${id}`, id, tenantId);
    fixture.raw.prepare("INSERT INTO musubo_line_usage (line_account_id, tenant_id, status, updated_at) VALUES (?, ?, ?, '2026-11-09')")
      .run(id, tenantId, usage);
  };
  const limit = async () => {
    const entitlements = await resolveTenantEntitlements(fixture.db, await getTenantBilling(fixture.db, tenantId), { now });
    return resolveBannerMonthlyLimit(fixture.db, tenantId, entitlements);
  };
  return { fixture, addLine, limit };
}

it('新料金の契約中は、請求の対象のLINE（稼働中・終了予定）1個につき 30枚', async () => {
  const { fixture, addLine, limit } = musuboFixture('active');
  addLine('line-a', 'active');
  addLine('line-b', 'ending');
  addLine('line-c', 'pending');
  addLine('line-d', 'ended');
  expect(await limit()).toEqual({ limit: 60, basis: 'accounts', accountCount: 2 });

  fixture.raw.prepare("UPDATE musubo_line_usage SET status='active' WHERE line_account_id='line-c'").run();
  expect(await limit()).toEqual({ limit: 90, basis: 'accounts', accountCount: 3 });

  fixture.raw.prepare("UPDATE musubo_line_usage SET status='ended' WHERE line_account_id='line-b'").run();
  expect(await limit()).toEqual({ limit: 60, basis: 'accounts', accountCount: 2 });
});

it('新料金のトライアル中は、LINEの数に関係なく統括全体で 10枚', async () => {
  const { addLine, limit } = musuboFixture('trialing');
  addLine('line-a', 'active');
  addLine('line-b', 'active');
  addLine('line-c', 'active');
  expect(await limit()).toEqual({ limit: 10, basis: 'trial', accountCount: null });
});

it('運営用の統括は、LINEの数に関係なく運営の既定の枚数のまま', async () => {
  const fixture = createTestD1();
  const entitlements = await resolveTenantEntitlements(fixture.db, await getTenantBilling(fixture.db, tenantId), { now });
  expect(await resolveBannerMonthlyLimit(fixture.db, tenantId, entitlements)).toEqual({ limit: 150, basis: 'exempt', accountCount: null });
});

it('止まっている統括は 0枚で、アカウントは数えない', async () => {
  const fixture = createTestD1();
  fixture.raw.prepare("UPDATE tenants SET plan_status='canceled', plan_key='pro' WHERE id=?").run(tenantId);
  const entitlements = await resolveTenantEntitlements(fixture.db, await getTenantBilling(fixture.db, tenantId), { now });
  expect(await resolveBannerMonthlyLimit(fixture.db, tenantId, entitlements)).toEqual({ limit: 0, basis: 'accounts', accountCount: null });
});
