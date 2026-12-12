import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { authMiddleware } from '../middleware/auth.js';
import { createTestD1, insertFriend, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { friends } from './friends.js';
import { routeClassification } from '../middleware/feature-enforcement.js';

describe('friend store lookup without friend contents', () => {
  let sqlite: SqliteD1;
  let app: Hono<Env>;
  beforeEach(() => {
    sqlite = createTestD1({ loginPolicy: 'off' });
    sqlite.raw.prepare("INSERT OR IGNORE INTO tenants(id,name) VALUES(?,'統括')").run(DEFAULT_TENANT_ID);
    sqlite.raw.prepare("INSERT INTO tenants(id,name) VALUES('other-tenant','別統括')").run();
    const account = sqlite.raw.prepare("INSERT INTO line_accounts(id,channel_id,name,line_display_name,channel_access_token,channel_secret,tenant_id) VALUES(?,?,?,?,'token','secret',?)");
    account.run('a', 'ca', '登録名A', '表示店A', DEFAULT_TENANT_ID);
    account.run('b', 'cb', '登録名B', null, DEFAULT_TENANT_ID);
    account.run('foreign', 'cf', '別店', '別店', 'other-tenant');
    const staff = sqlite.raw.prepare(`INSERT INTO staff_members(id,name,role,access_level,api_key,permission_keys,account_scope,tenant_id)
      VALUES(?,?,'staff','full',?,'["/friends"]',?,?)`);
    staff.run('hq', '統括担当', 'key-hq', 'all', DEFAULT_TENANT_ID);
    staff.run('store', '店担当', 'key-store', 'accounts', DEFAULT_TENANT_ID);
    staff.run('empty', '割当なし', 'key-empty', 'accounts', DEFAULT_TENANT_ID);
    sqlite.raw.prepare("INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES('store','a','2026-12-11')").run();
    for (const [id, store] of [['fa','a'],['fb','b'],['ff','foreign'],['unassigned',null]] as const) {
      insertFriend(sqlite.raw, id, { line_account_id: store, display_name: '秘密の名前', metadata: '{"memo":"秘密のメモ"}' });
    }
    app = new Hono<Env>();
    app.use('*', authMiddleware);
    app.route('/', friends);
  });
  afterEach(() => sqlite.raw.close());
  const get = (id: string, key = 'key-hq') => app.request(`/api/friends/${id}/store`, {
    headers: { Authorization: `Bearer ${key}` },
  }, { DB: sqlite.db } as Env['Bindings']);

  it('returns exactly the store ID and display name, without friend contents', async () => {
    const prepare = vi.spyOn(sqlite.db, 'prepare');
    const response = await get('fa');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    // Inspect the real SQL, so returning a small response after SELECT * cannot pass.
    const friendReads = prepare.mock.calls.map(([sql]) => sql).filter(sql => /\bFROM\s+friends\b/i.test(sql));
    expect(friendReads).toHaveLength(1);
    const projection = friendReads[0]!.split(/\bFROM\b/i)[0]!;
    expect(projection).not.toMatch(/\*|\bf\s*\./i);
    expect(await response.json()).toEqual({ success: true, data: { lineAccountId: 'a', displayName: '表示店A' } });
  });
  it('uses the registration name when no display name exists', async () => {
    expect(await (await get('fb')).json()).toEqual({ success: true, data: { lineAccountId: 'b', displayName: '登録名B' } });
  });
  it('lets an assigned store staff read only their assigned store', async () => {
    expect((await get('fa', 'key-store')).status).toBe(200);
    const denied = await get('fb', 'key-store');
    const absent = await get('missing', 'key-store');
    expect(denied.status).toBe(404);
    expect(absent.status).toBe(404);
    expect(await denied.json()).toEqual(await absent.json());
  });
  it('keeps tenant boundaries even for all-store staff', async () => {
    const denied = await get('ff');
    const absent = await get('missing');
    expect(denied.status).toBe(404);
    expect(absent.status).toBe(404);
    expect(await denied.json()).toEqual(await absent.json());
  });
  it.each(['key-hq','key-store','key-empty'])('treats an unassigned friend like a missing friend: %s', async key => {
    const response = await get('unassigned', key);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(await (await get('missing', key)).json());
  });
  it('treats an archived store like a missing friend', async () => {
    sqlite.raw.prepare("UPDATE line_accounts SET archived_at = '2026-12-11' WHERE id = 'b'").run();
    const response = await get('fb');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(await (await get('missing')).json());
  });
  it('does not widen an empty assignment to all stores', async () => {
    expect((await get('fa','key-empty')).status).toBe(404);
  });
  it('does not depend on the mileage feature', () => {
    expect(routeClassification('/api/friends/:id/store', 'GET')).toMatchObject({ kind: 'core' });
  });
  it('requires authentication', async () => {
    const response = await app.request('/api/friends/fa/store', {}, { DB: sqlite.db } as Env['Bindings']);
    expect(response.status).toBe(401);
  });
});
