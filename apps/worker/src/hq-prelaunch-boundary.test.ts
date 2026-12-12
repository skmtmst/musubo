import { afterEach, beforeEach, expect, it } from 'vitest';
import { app } from './index.js';
import type { Env } from './worker-env.js';
import { createTestD1 } from './test-utils/d1-sqlite.js';
import { sha256Hex } from './middleware/auth.js';

let fixture: ReturnType<typeof createTestD1>;
beforeEach(async () => {
  fixture = createTestD1();
  fixture.raw.exec(`INSERT INTO tenants(id,name) VALUES('tenant','Fixture');
    INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope) VALUES('actor','Fixture','staff','unused','tenant','accounts');`);
  fixture.raw.prepare('INSERT INTO admin_sessions(token_hash,staff_id,expires_at) VALUES(?,?,?)')
    .run(await sha256Hex('fixture-session'), 'actor', new Date(Date.now() + 3600_000).toISOString());
});
afterEach(() => fixture.raw.close());
const headers = { Cookie: 'lh_admin_session=fixture-session; lh_csrf=fixture-csrf', 'X-CSRF-Token': 'fixture-csrf' };
function env(extra: Partial<Env['Bindings']> = {}) { return { DB: fixture.db, ...extra } as Env['Bindings']; }

it('public billing webhook reaches its configuration and signature checks without staff', async () => {
  expect((await app.request('/api/hq/billing/webhook', { method: 'POST', body: '{}' }, env())).status).toBe(503);
  expect((await app.request('/api/hq/billing/webhook', { method: 'POST', body: '{}' }, env({ STRIPE_BILLING_WEBHOOK_SECRET: 'fixture-secret' }))).status).toBe(400);
});
it.each(['/api/hq/notices', '/api/hq/notices/line-registration', '/api/hq/notices/line-registration/status', '/api/hq/support/summary'])(
  'account-scoped staff can read their own %s', async path => {
    const res = await app.request(path, { headers }, env());
    expect(res.status, await res.clone().text()).toBe(200);
  },
);
it('account-scoped staff can acknowledge their notice', async () => {
  const res = await app.request('/api/hq/notices/missing/read', { method: 'POST', headers, body: '{}' }, env());
  expect(res.status, await res.clone().text()).toBe(200);
});
it('tenant management remains restricted and anonymous personal reads require authentication', async () => {
  expect((await app.request('/api/hq/billing/summary', { headers }, env())).status).toBe(403);
  expect((await app.request('/api/hq/notices', {}, env())).status).toBe(401);
  fixture.raw.exec("UPDATE staff_members SET role='owner', account_scope='all' WHERE id='actor'");
  const res = await app.request('/api/hq/billing/summary', { headers }, env());
  expect(res.status, await res.clone().text()).toBe(200);
});
