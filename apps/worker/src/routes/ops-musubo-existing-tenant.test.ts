import { beforeEach, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { opsMusuboExistingTenant } from './ops-musubo-existing-tenant.js';

let database: SqliteD1;
const admin: AuthenticatedStaff = { id: 'ops-master', name: '運営担当', role: 'owner', readOnly: false, tenantId: null };
const viewer: AuthenticatedStaff = { ...admin, readOnly: true };
const outsider: AuthenticatedStaff = { id: 'store-owner', name: '店の人', role: 'owner', readOnly: false, tenantId: 'tenant-shed' };
const route = '/api/ops/tenants/tenant-shed/musubo-pricing-switch';

function app(staff: AuthenticatedStaff) {
  const hono = new Hono<Env>();
  hono.use('*', async (c, next) => { c.set('staff', staff); await next(); });
  hono.route('/', opsMusuboExistingTenant);
  return hono;
}
function environment(): Env['Bindings'] { return { DB: database.db } as Env['Bindings']; }
function body(input: unknown) { return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }; }
const count = (table: string) => (database.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

beforeEach(() => {
  database = createTestD1();
  database.raw.prepare("INSERT INTO staff_members (id,name,role,api_key) VALUES ('ops-master','運営担当','owner','fixture-key')").run();
  database.raw.prepare("INSERT INTO staff_members (id,name,role,api_key) VALUES ('store-owner','店の人','owner','fixture-key-2')").run();
  database.raw.prepare("INSERT INTO platform_admins (staff_id,is_active) VALUES ('ops-master',1)").run();
  database.raw.prepare("INSERT INTO tenants (id,name,status,plan_key,plan_status) VALUES ('tenant-shed','運営の会社','active','pro','exempt')").run();
  for (const id of ['line-1', 'line-2']) {
    database.raw.prepare("INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret,tenant_id,is_active) VALUES (?,?,?,?,?,?,1)")
      .run(id, `channel-${id}`, `店 ${id}`, 'fixture-token', 'fixture-secret', 'tenant-shed');
  }
});

it('下見は運営だけが見られ、何も書かない', async () => {
  expect((await app(outsider).request(route, {}, environment())).status).toBe(403);
  const preview = await app(viewer).request(route, {}, environment());
  expect(preview.status).toBe(200);
  expect(await preview.json()).toMatchObject({ success: true, data: {
    tenantId: 'tenant-shed', interval: 'month', condition: { id: 'normal', trialPeriod: { unit: 'days', value: 30 } },
    lines: [{ id: 'line-1' }, { id: 'line-2' }], carriedOver: [],
    price: { lineCount: 2, lineBasicMonthlyYen: 13_800, headquartersMonthlyYen: 5_500, monthlyTotalYen: 19_300 },
  } });
  expect(count('musubo_tenant_billing')).toBe(0);
  expect(count('musubo_line_usage')).toBe(0);
  expect((await app(admin).request(`${route}?interval=week`, {}, environment())).status).toBe(400);
});

it('実行は書き込める運営だけができ、下見と同じLINEのときだけ契約と利用の記録を入れて監査に残す', async () => {
  const request = { interval: 'month', expectedLineIds: ['line-1', 'line-2'] };
  expect((await app(viewer).request(route, body(request), environment())).status).toBe(403);
  expect((await app(outsider).request(route, body(request), environment())).status).toBe(403);
  expect((await app(admin).request(route, body({ interval: 'month', expectedLineIds: [] }), environment())).status).toBe(400);
  for (const expectedCarriedOverLineIds of [['line-9'], ['line-1', 'line-1'], 'line-1']) {
    expect((await app(admin).request(route, body({ ...request, expectedCarriedOverLineIds }), environment())).status).toBe(400);
  }
  const stale = await app(admin).request(route, body({ interval: 'month', expectedLineIds: ['line-1'] }), environment());
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ reason: 'changed' });
  expect(count('musubo_tenant_billing')).toBe(0);

  const applied = await app(admin).request(route, body(request), environment());
  expect(applied.status).toBe(201);
  expect(database.raw.prepare('SELECT status,billing_interval,core_subscription_id FROM musubo_tenant_billing WHERE tenant_id=?').get('tenant-shed'))
    .toEqual({ status: 'trialing', billing_interval: 'month', core_subscription_id: null });
  expect(count('musubo_line_usage')).toBe(2);
  expect(database.raw.prepare('SELECT plan_key,plan_status FROM tenants WHERE id=?').get('tenant-shed'))
    .toEqual({ plan_key: 'musubo', plan_status: 'exempt' });
  expect(database.raw.prepare("SELECT COUNT(*) AS n FROM platform_audit_logs WHERE action='tenant.musubo_pricing.switch' AND tenant_id='tenant-shed'").get())
    .toEqual({ n: 1 });

  const again = await app(admin).request(route, body(request), environment());
  expect(again.status).toBe(409);
  expect(await again.json()).toMatchObject({ reason: 'already_switched' });
  expect(count('musubo_tenant_billing')).toBe(1);
  expect(count('musubo_line_usage')).toBe(2);
});

it('統括が無い・使える条件が無いときは書かずに断る', async () => {
  expect((await app(admin).request('/api/ops/tenants/missing/musubo-pricing-switch', {}, environment())).status).toBe(409);
  const unknownCondition = await app(admin).request(`${route}?conditionId=nope`, {}, environment());
  expect(unknownCondition.status).toBe(409);
  expect(count('musubo_tenant_billing')).toBe(0);
});
