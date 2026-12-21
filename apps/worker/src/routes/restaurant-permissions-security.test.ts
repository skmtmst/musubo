import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { authMiddleware } from '../middleware/auth.js';
import { tenantScopeMiddleware } from '../middleware/tenant-scope.js';
import { featureEnforcementMiddleware } from '../middleware/feature-enforcement.js';
import { piiMaskMiddleware } from '../middleware/impersonation.js';
import { sensitiveOperationMiddleware } from '../middleware/sensitive-step-up.js';
import { createStyleScheduleFixture } from '../test-utils/style-schedule-fixture.js';
import { restaurantTest } from './restaurant-test.js';

let fixture: ReturnType<typeof createStyleScheduleFixture>;
let app: Hono<Env>;

beforeEach(() => {
  fixture = createStyleScheduleFixture();
  // 実サービスへ通信せず、店舗の接続状態も合成データだけで調べる。
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  fixture.raw.prepare('UPDATE tenants SET feature_packs=? WHERE id=?')
    .run('["restaurant"]', DEFAULT_TENANT_ID);
  fixture.raw.prepare('UPDATE rt_organizations SET tenant_id=?').run(DEFAULT_TENANT_ID);
  fixture.raw.prepare(`INSERT INTO staff_members
    (id,name,role,api_key,tenant_id,account_scope,permission_keys,view_permission_keys)
    VALUES('permissions-staff','試験担当','staff','permissions-test-key',?,'all','[]','[]')`)
    .run(DEFAULT_TENANT_ID);
  app = new Hono<Env>();
  app.use('*', authMiddleware);
  app.use('*', tenantScopeMiddleware);
  app.use('/api/*', piiMaskMiddleware);
  app.use('/api/*', featureEnforcementMiddleware);
  app.use('/api/*', sensitiveOperationMiddleware);
  app.route('/', restaurantTest);
});

afterEach(() => { fixture.raw.close(); vi.unstubAllGlobals(); });

function request(path: string, method = 'GET', body?: unknown) {
  return app.request(`/api/restaurant-test/${path}`, {
    method,
    headers: { Authorization: 'Bearer permissions-test-key', 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, { DB: fixture.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true' } as Env['Bindings']);
}

function grant(edit: string[] = [], view: string[] = []) {
  fixture.raw.prepare('UPDATE staff_members SET permission_keys=?,view_permission_keys=? WHERE id=?')
    .run(JSON.stringify(edit), JSON.stringify(view), 'permissions-staff');
}

describe('飲食予約の操作権限', () => {
  const operations = [
    ['POST', 'reservations/manual', { storeId: 'store' }],
    ['POST', 'reservations/walk-in', { storeId: 'store' }],
    ['POST', 'reservations/holds', { storeId: 'store' }],
    ['PATCH', 'reservations/r', { status: 'cancelled', expectedVersion: 1 }],
    ['PATCH', 'reservations/r', { guestCount: 3, expectedVersion: 1 }],
    ['PATCH', 'reservations/r', { tableId: 't1', expectedVersion: 1 }],
    ['POST', 'reservations/r/attendance', { action: 'visited', expectedVersion: 1, requestId: 'permissions-visit' }],
    ['POST', 'reservations/r/attendance', { action: 'depart', expectedVersion: 1, requestId: 'permissions-depart' }],
    ['POST', 'reservations/r/visit', { kind: 'visited', expectedVersion: 1, requestId: 'permissions-legacy' }],
    ['DELETE', 'reservations/r/visit', undefined],
  ] as const;

  it.each(operations)('キーなしでは %s %s を業務処理前に拒否する', async (method, path, body) => {
    const response = await request(`${path}?account_id=a`, method, body);
    expect(response.status).toBe(403);
    expect(fixture.raw.prepare("SELECT status,guest_count FROM rt_reservations WHERE id='r'").get())
      .toEqual({ status: 'confirmed', guest_count: 2 });
  });

  it('予約のviewだけでは取消を許さない', async () => {
    grant([], ['/restaurant-test/reservations']);
    expect((await request('reservations/r?account_id=a', 'PATCH', { status: 'cancelled', expectedVersion: 1 })).status).toBe(403);
  });

  it('予約のeditがあれば担当店の予約を取り消せる', async () => {
    grant(['/restaurant-test/reservations']);
    expect((await request('reservations/r?account_id=a', 'PATCH', { status: 'cancelled', expectedVersion: 1 })).status).toBe(200);
  });
});

describe('閲覧者へ返す飲食予約の個人情報', () => {
  it('電話は一部だけにし、内部メモは返さない', async () => {
    grant([], ['/restaurant-test/reservations']);
    fixture.raw.prepare("UPDATE staff_members SET access_level='read_only' WHERE id='permissions-staff'").run();
    fixture.raw.prepare("UPDATE rt_reservations SET customer_phone=?,note=? WHERE id='r'")
      .run('00000000000', '試験用の内部メモ');
    const response = await request('snapshot?account_id=a');
    expect(response.status).toBe(200);
    const body = await response.json() as { data: { reservations: Array<Record<string, unknown>> } };
    expect(body.data.reservations[0]).toMatchObject({ customer_phone: '000-****-0000', note: null });
    expect(JSON.stringify(body)).not.toContain('試験用の内部メモ');
    expect(JSON.stringify(body)).not.toContain('00000000000');
  });
});

describe('担当する店舗の境界', () => {
  beforeEach(() => {
    grant(['/restaurant-test/reservations']);
    fixture.raw.prepare("UPDATE staff_members SET account_scope='accounts' WHERE id='permissions-staff'").run();
    fixture.raw.exec(`INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at)
      VALUES('permissions-staff','a',datetime('now'));
      INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status)
      VALUES('foreign-r','foreign-store','phone','試験',2,'2026-11-01T01:00:00Z','2026-11-01T02:00:00Z','confirmed');`);
  });

  it('tenant_idを併記してもsnapshotに担当外の店舗を返さない', async () => {
    const response = await request(`snapshot?account_id=a&tenant_id=${DEFAULT_TENANT_ID}`);
    expect(response.status).toBe(200);
    const body = await response.json() as { data: { stores: Array<{ id: string }> } };
    expect(body.data.stores.map(store => store.id)).toEqual(['store']);
  });

  it('tenant_idを併記しても担当外店舗の来店を記録できない', async () => {
    const response = await request(`reservations/foreign-r/attendance?account_id=a&tenant_id=${DEFAULT_TENANT_ID}`,
      'POST', { action: 'visited', expectedVersion: 1, requestId: 'permissions-foreign' });
    expect(response.status).toBe(403);
    expect(fixture.raw.prepare("SELECT status FROM rt_reservations WHERE id='foreign-r'").get())
      .toEqual({ status: 'confirmed' });
  });
});
