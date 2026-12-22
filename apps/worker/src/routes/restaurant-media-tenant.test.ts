import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { authMiddleware } from '../middleware/auth.js';
import { tenantScopeMiddleware } from '../middleware/tenant-scope.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { findRestaurantMediaBySender } from '../services/restaurant-reservation-email.js';
import { loadStoreMediaEmailImportStates } from '../services/restaurant-media-email-import.js';
import { saveStoreMediaEmailImportSetting } from '../services/restaurant-media-email-resume.js';
import { restaurantTest } from './restaurant-test.js';

let fixture: SqliteD1;
let app: Hono<Env>;
const otherTenant = '00000000-0000-4000-8000-000000000099';
beforeEach(() => {
  fixture = createTestD1({ loginPolicy: 'off', foreignKeys: true });
  fixture.raw.prepare('INSERT INTO tenants(id,name,feature_packs) VALUES(?,?,?)').run(otherTenant, '契約先B', '["restaurant"]');
  fixture.raw.prepare('UPDATE tenants SET feature_packs=? WHERE id=?').run('["restaurant"]', DEFAULT_TENANT_ID);
  for (const [suffix, tenant] of [['a', DEFAULT_TENANT_ID], ['b', otherTenant]]) {
    fixture.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope) VALUES(?,?,'owner',?,?,'all')").run(suffix, suffix, `key-${suffix}`, tenant);
    fixture.raw.prepare('INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES(?,?,?,?,?,?)').run(suffix, suffix, suffix, '', '', tenant);
    fixture.raw.prepare('INSERT INTO rt_organizations(id,account_id,tenant_id,name) VALUES(?,?,?,?)').run(suffix, suffix, tenant, suffix);
    fixture.raw.prepare('INSERT INTO rt_stores(id,organization_id,line_account_id,name,code) VALUES(?,?,?,?,?)').run(suffix, suffix, suffix, suffix, suffix);
  }
  fixture.raw.exec("INSERT INTO rt_media(id,code,name,parser_key) VALUES('standard','standard','共通媒体','standard')");
  app = new Hono<Env>();
  app.use('*', authMiddleware);
  app.use('*', tenantScopeMiddleware);
  app.route('/', restaurantTest);
});
afterEach(() => fixture.raw.close());
function request(tenant: string, path: string, method = 'GET', body?: unknown) {
  return app.request(`/api/restaurant-test/${path}${path.includes('?') ? '&' : '?'}account_id=${tenant}`, {
    method, headers: { Authorization: `Bearer key-${tenant}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, { DB: fixture.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true' } as Env['Bindings']);
}
async function codes(tenant: string, path: string) {
  const response = await request(tenant, path);
  expect(response.status).toBe(200);
  const body = await response.json() as { data: Array<{ code: string }> };
  return body.data.map(row => row.code);
}
describe('追加媒体の契約先分離', () => {
  it.each(['media', 'media-links?storeId=b', 'channels?storeId=b'])('%s に他契約先が追加した媒体を出さず標準は出す', async path => {
    expect((await request('a', 'media', 'POST', { code: 'gourmet_a', name: 'A専用' })).status).toBe(201);
    expect(await codes('b', path)).not.toContain('gourmet_a');
    expect(await codes('b', path)).toContain('standard');
    expect(await codes('a', path.replace('storeId=b', 'storeId=a'))).toContain('gourmet_a');
  });
  it('同じコードを契約先別に追加でき、自分の契約先での重複は拒否する', async () => {
    const body = { code: 'gourmet_same', name: '媒体' };
    expect((await request('a', 'media', 'POST', body)).status).toBe(201);
    expect((await request('b', 'media', 'POST', body)).status).toBe(201);
    expect((await request('a', 'media', 'POST', body)).status).toBe(409);
    expect(fixture.raw.prepare("SELECT tenant_id FROM rt_media WHERE code='gourmet_same' ORDER BY tenant_id").all()).toEqual([{ tenant_id: DEFAULT_TENANT_ID }, { tenant_id: otherTenant }]);
  });
  it('他契約先の媒体コードを知っていてもリンクを保存できない', async () => {
    await request('a', 'media', 'POST', { code: 'gourmet_private', name: '専用' });
    const input = { storeId: 'b', pageUrl: 'https://example.test/b', loginUrl: null, closeOnBooking: false, expectedVersion: 0 };
    expect((await request('b', 'media-links/gourmet_private', 'PUT', input)).status).toBe(400);
    expect(fixture.raw.prepare('SELECT * FROM rt_store_media_links').all()).toEqual([]);
    await request('b', 'media', 'POST', { code: 'gourmet_private', name: 'B専用' });
    expect((await request('b', 'media-links/gourmet_private', 'PUT', input)).status).toBe(200);
    expect(fixture.raw.prepare('SELECT m.tenant_id FROM rt_store_media_links l JOIN rt_media m ON m.id=l.media_id').get()).toEqual({ tenant_id: otherTenant });
  });
  it('受信メールの送信元解決と取込状態も店舗の契約先で絞る', async () => {
    fixture.raw.prepare(`INSERT INTO rt_media(id,tenant_id,code,name,parser_key,sender_addresses)
      VALUES('private-email',?,'hotpepper','A専用予約媒体','hotpepper','["sender@example.test"]')`).run(DEFAULT_TENANT_ID);
    const env = { DB: fixture.db } as Env['Bindings'];
    expect(await findRestaurantMediaBySender(env, 'sender@example.test', 'a')).toMatchObject({ id: 'private-email' });
    expect(await findRestaurantMediaBySender(env, 'sender@example.test', 'b')).toBeNull();
    expect(await findRestaurantMediaBySender(env, 'sender@example.test')).toBeNull();
    expect((await loadStoreMediaEmailImportStates(fixture.db, 'a')).has('private-email')).toBe(true);
    expect((await loadStoreMediaEmailImportStates(fixture.db, 'b')).has('private-email')).toBe(false);
    expect(await saveStoreMediaEmailImportSetting({ env, storeId: 'b', mediaCode: 'hotpepper', enabled: false, expectedVersion: 0, actorId: 'b' })).toMatchObject({ ok: false, status: 400 });
    expect(fixture.raw.prepare('SELECT * FROM rt_store_media_email_settings').all()).toEqual([]);
  });
  it('同じ送信元とコードでも所属する媒体IDに解決する', async () => {
    for (const [id, tenant] of [['email-a', DEFAULT_TENANT_ID], ['email-b', otherTenant]]) {
      fixture.raw.prepare(`INSERT INTO rt_media(id,tenant_id,code,name,parser_key,sender_addresses)
        VALUES(?,?,'hotpepper',?,'hotpepper','["sender@example.test"]')`).run(id, tenant, id);
    }
    const env = { DB: fixture.db } as Env['Bindings'];
    expect(await findRestaurantMediaBySender(env, 'sender@example.test', 'a')).toMatchObject({ id: 'email-a' });
    expect(await findRestaurantMediaBySender(env, 'sender@example.test', 'b')).toMatchObject({ id: 'email-b' });
  });
});
