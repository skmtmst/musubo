import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { readFileSync, writeFileSync } from 'node:fs';
import { BUNDLE_PRESETS, DEFAULT_TENANT_ID, scopeLevelsToKeys } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { restaurantTest } from './restaurant-test.js';
import { restaurantGoogle } from './restaurant-google.js';
import { restaurantGoogleProfile } from './restaurant-google-profile.js';
import { restaurantGooglePosts } from './restaurant-google-posts.js';
import { restaurantGooglePerformance } from './restaurant-google-performance.js';
import { restaurantGoogleHoursWorkspace } from './restaurant-google-hours-workspace.js';
import { ADMIN_SESSION_BEARER_PREFIX, authMiddleware } from '../middleware/auth.js';
import { isStaffExplicitAllow, permissionForApiPath } from '../middleware/auth/permissions/auth.js';
import { createStyleScheduleFixture } from '../test-utils/style-schedule-fixture.js';

function keyFor(path: string): string | null {
  const root = '/api/restaurant-test/';
  if (!path.startsWith(root)) return null;
  const name = path.slice(root.length).split('/')[0];
  if (['inventory', 'inventory-rules', 'closures', 'channel-close-tasks', 'close-notification-settings', 'service-period-boundary'].includes(name)) return '/restaurant-test/inventory';
  if (['google', 'gbp'].includes(name) && !path.endsWith('/oauth/callback')) return '/restaurant-test/google';
  if (['menu', 'menus'].includes(name) && !path.endsWith('/payment')) return '/restaurant-test/menu';
  if (['tables', 'floors'].includes(name)) return '/restaurant-test/tables';
  if (['followups', 'line-flows'].includes(name)) return '/restaurant-test/line-followup';
  return null;
}
const routers = [restaurantTest, restaurantGoogle, restaurantGoogleProfile, restaurantGooglePosts, restaurantGooglePerformance, restaurantGoogleHoursWorkspace];
const writes = [...new Map(routers.flatMap(router => router.routes)
  .filter(r => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method) && keyFor(r.path))
  .map(r => [`${r.method} ${r.path}`, { method: r.method, path: r.path, key: keyFor(r.path)! }])).values()];
const resolved = (path: string) => path.replace(/:[^/]+/g, 'missing');
const env = { DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true', GOOGLE_BUSINESS_ENABLED: 'true' } as Env['Bindings'];

afterEach(() => vi.unstubAllGlobals());

describe('5画面の更新は実ルート単体でも鍵が必要', () => {
  it.each(['none', 'view', 'other-feature'] as const)('%sだけでは全対象ルートを業務書込・外部通信より手前で403にする', async level => {
    const fixture = createStyleScheduleFixture();
    fixture.raw.prepare("UPDATE tenants SET feature_packs='[\"restaurant\"]'").run();
    const before = fixture.raw.prepare('SELECT total_changes() n').get();
    try {
    const fetch = vi.fn(() => { throw new Error('unauthorized network'); });
    vi.stubGlobal('fetch', fetch);
    for (const route of writes) {
      // 各routerを単独マウントする。上位authによる偶然の拒否に依存しない。
      const router = routers.find(r => r.routes.some(x => x.path === route.path && x.method === route.method))!;
      const app = new Hono<Env>();
      app.use('*', async (c, next) => { c.set('staff', { id: 's', name: '担当', role: 'staff', readOnly: false, permissionKeys: level === 'other-feature' ? ['/friends'] : [], viewPermissionKeys: level === 'view' ? [route.key] : [], credential: 'session', tenantId: DEFAULT_TENANT_ID }); await next(); });
      app.route('/', router);
      const response = await app.request(resolved(route.path) + '?account_id=a', { method: route.method, headers: { 'Content-Type': 'application/json' }, body: '{}' }, { ...env, DB: fixture.db });
      expect(response.status, `${route.method} ${route.path}`).toBe(403);
    }
    expect(writes.length).toBeGreaterThan(50);
    expect(fixture.raw.prepare('SELECT total_changes() n').get()).toEqual(before);
    expect(fetch).not.toHaveBeenCalled();
    if (process.env.RESTAURANT_SCOPE_REPORT) writeFileSync(`${process.env.RESTAURANT_SCOPE_REPORT}.${level}.json`, JSON.stringify(writes.map(route => ({ ...route, status: 403 })), null, 2));
    } finally { fixture.raw.close(); }
  });
  it('旧例外許可を通さず入口と画面の鍵が一致する', () => {
    for (const route of writes) {
      expect(isStaffExplicitAllow(route.method, resolved(route.path)), route.path).toBe(false);
      expect(permissionForApiPath(resolved(route.path)), route.path).toBe(route.key);
    }
  });
});

it('既存operationsは移行後に在庫・卓・メニュー・来店フォローを実際に更新でき、Googleの同期も鍵検査を通る', async () => {
  const fixture = createStyleScheduleFixture();
  try {
    fixture.raw.prepare('UPDATE rt_organizations SET tenant_id=?').run(DEFAULT_TENANT_ID);
    fixture.raw.prepare("UPDATE tenants SET feature_packs='[\"restaurant\"]'").run();
    fixture.raw.prepare(`INSERT INTO staff_members(id,name,role,api_key,tenant_id,role_bundle,permission_keys,view_permission_keys,account_scope)
      VALUES('operator','運用','staff','operator-key',?,'operations','[]','[]','all')`).run(DEFAULT_TENANT_ID);
    fixture.raw.exec(readFileSync(new URL('../../../../packages/db/migrations/832_restaurant_scope_items.sql', import.meta.url), 'utf8'));
    const rawToken = 'restaurant-operator-session';
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawToken)))).map(b => b.toString(16).padStart(2, '0')).join('');
    fixture.raw.prepare("INSERT INTO admin_sessions(token_hash,staff_id,expires_at) VALUES(?,'operator','2099-01-01T00:00:00Z')").run(hash);
    const app = new Hono<Env>(); app.use('*', authMiddleware); app.route('/', restaurantTest); app.route('/', restaurantGoogle);
    const bindings = { ...env, DB: fixture.db, DEPLOY_ENV: 'test' } as Env['Bindings'];
    const req = (path: string, method: string, body?: unknown) => app.request(`/api/restaurant-test/${path}?account_id=a`, {
      method, headers: { Authorization: `Bearer ${ADMIN_SESSION_BEARER_PREFIX}${rawToken}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, bindings);
    expect((await req('tables/t1', 'PATCH', { label: '運用が変更した卓' })).status).toBe(200);
    expect(fixture.raw.prepare("SELECT label FROM rt_tables WHERE id='t1'").get()).toEqual({ label: '運用が変更した卓' });
    expect((await req('menu/course', 'PATCH', { name: '運用が変更したメニュー' })).status).toBe(200);
    expect(fixture.raw.prepare("SELECT name FROM rt_menu_items WHERE id='course'").get()).toEqual({ name: '運用が変更したメニュー' });
    const closure = await req('closures', 'POST', { storeId: 'store', startDate: '2098-01-10', endDate: '2098-01-10', allDay: true, kind: 'temporary_closed', tableIds: [], notifyMedia: false });
    expect(closure.status, await closure.clone().text()).toBe(201);
    expect(fixture.raw.prepare("SELECT COUNT(*) n FROM rt_closures WHERE store_id='store'").get()).toEqual({ n: 1 });
    await req('followups/store', 'GET');
    const followup = await req('followups/store/rows/reservation_created', 'PUT', { expectedRowVersion: 1, enabled: false });
    expect(followup.status, await followup.clone().text()).toBe(200);
    expect(fixture.raw.prepare("SELECT version FROM rt_store_followup_rows WHERE store_id='store' AND trigger='reservation_created'").get()).toEqual({ version: 2 });
    expect((await req('google/reviews/sync', 'POST', {})).status).not.toBe(403);
    const expected = scopeLevelsToKeys(BUNDLE_PRESETS.operations.levels);
    const saved = fixture.raw.prepare("SELECT permission_keys,view_permission_keys FROM staff_members WHERE id='operator'").get() as { permission_keys: string; view_permission_keys: string };
    expect(JSON.parse(saved.permission_keys)).toEqual(expected.edit.filter(k => k.startsWith('/restaurant-test/')));
    expect(JSON.parse(saved.view_permission_keys)).toEqual([]);
  } finally { fixture.raw.close(); }
});

it.each([
  ['operations', [200,200,200,200,200]],
  ['reception', [200,403,200,200,403]],
  ['view_only', [200,200,200,200,200]],
] as const)('%sは5画面の閲覧範囲だけを開ける', async (bundle, expected) => {
  const fixture = createStyleScheduleFixture();
  try {
    fixture.raw.prepare('UPDATE rt_organizations SET tenant_id=?').run(DEFAULT_TENANT_ID);
    fixture.raw.prepare("UPDATE tenants SET feature_packs='[\"restaurant\"]'").run();
    fixture.raw.prepare(`INSERT INTO staff_members(id,name,role,api_key,tenant_id,role_bundle,permission_keys,view_permission_keys,account_scope,access_level)
      VALUES('reader','担当','staff','reader-key',?,?,'[]','[]','all',?)`).run(DEFAULT_TENANT_ID,bundle,bundle==='view_only'?'read_only':'full');
    fixture.raw.exec(readFileSync(new URL('../../../../packages/db/migrations/832_restaurant_scope_items.sql', import.meta.url),'utf8'));
    const rawToken='restaurant-reader-session';
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(rawToken)))).map(b=>b.toString(16).padStart(2,'0')).join('');
    fixture.raw.prepare("INSERT INTO admin_sessions(token_hash,staff_id,expires_at) VALUES(?,'reader','2099-01-01T00:00:00Z')").run(hash);
    const app=new Hono<Env>();app.use('*',authMiddleware);app.route('/',restaurantTest);app.route('/',restaurantGoogle);
    const paths=['inventory/day&storeId=store&date=2026-11-01','google/connection','menus&storeId=store','floors&storeId=store','followups/store'];
    for(const [i,path] of paths.entries()) {
      const [name,...params]=path.split('&');
      const response=await app.request(`/api/restaurant-test/${name}?account_id=a&${params.join('&')}`,{headers:{Authorization:`Bearer ${ADMIN_SESSION_BEARER_PREFIX}${rawToken}`}}, {...env,DB:fixture.db});
      expect(response.status,path).toBe(expected[i]);
    }
  } finally {fixture.raw.close();}
});
